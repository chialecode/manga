import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { createId, MangaError, type CommandResult, type SearchHit, type SearchQuery } from "@manga/contracts";
import { migrateAgentMedia, type AgentMediaMigration } from "./migrate-agent-media.ts";
import { ensureV18Columns, migrateV18, type VirtualEntryMigration } from "./migrate-v18.ts";
import { migrateV19, type OwnershipMigration } from "./migrate-v19.ts";
import { ensureV20Columns, type MediaTagsMigration } from "./migrate-v20.ts";
import { ensureV21VideoClips, type VideoClipsMigration } from "./migrate-v21.ts";
import { ensureV22AcquisitionColumns, type AcquisitionV22Migration } from "./migrate-v22.ts";
import { BASE_SCHEMA_SQL, PRODUCT_SCHEMA_VERSION, V10_SCHEMA_SQL, V10_TABLES_SQL, V11_SCHEMA_SQL, V11_TABLES_SQL, V12_SCHEMA_SQL, V12_TABLES_SQL, V13_SCHEMA_SQL, V13_TABLES_SQL, V14_TABLES_SQL, V15_TABLES_SQL, V16_BACKFILL_SQL, V16_TABLES_SQL, V17_SCHEMA_SQL, V17_TABLES_SQL, V18_TABLES_SQL, V2_SCHEMA_SQL, V3_SCHEMA_SQL, V4_SCHEMA_SQL, V5_SCHEMA_SQL, V6_SCHEMA_SQL, V7_SCHEMA_SQL, V8_SCHEMA_SQL, V9_CREATIVE_SQL, V9_SCHEMA_SQL } from "./sql.ts";
import { ngramsFor, matchQuery } from "./ngrams.ts";
import { migrateWorkspace, type WorkspaceMigration } from "./migrate-workspace.ts";
import * as schema from "./schema.ts";

export type DrizzleStoreOptions = {
  profileDir: string;
  hostId: string;
  crashAt?: string;
  attachmentsDir?: string;
  /** The partition the application-managed library path lives in; defaults to `resources` next to the database. */
  resourcesDir?: string;
  /** The partition the files made for works live in (A-79); defaults to `works` next to the database. */
  worksDir?: string;
};

export type Mutation = {
  sql: string;
  params?: Array<string | number | bigint | null | Uint8Array | Buffer>;
};

export type CommitInput = {
  mutations: Mutation[];
  events: Array<{ type: string; payload: Record<string, unknown> }>;
  idempotencyKey?: string;
  commandId?: string;
  result?: unknown;
};

type SqliteDb = InstanceType<typeof Database>;

/**
 * Writes an atomic backup snapshot of the database (including committed WAL pages) with `agent_requests` (A-83)
 * and `dictation_history` (VOICE-16 / H1) stripped and vacuumed before renaming into place.
 * `VACUUM INTO` writes the snapshot page by page, so a large library is never held in memory whole.
 */
export function copyDatabaseForBackup(sqlite: SqliteDb, backupPath: string): void {
  const partial = `${backupPath}.partial`;
  fs.rmSync(partial, { force: true });
  sqlite.prepare("VACUUM INTO ?").run(partial);
  const copy = new Database(partial);
  try {
    let stripped = false;
    if (copy.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_requests'").get()) {
      copy.exec("DELETE FROM agent_requests");
      stripped = true;
    }
    if (copy.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='dictation_history'").get()) {
      copy.exec("DELETE FROM dictation_history");
      stripped = true;
    }
    if (stripped) {
      copy.exec("VACUUM");
    }
  } finally {
    copy.close();
  }
  fs.renameSync(partial, backupPath);
}

export class DrizzleStore {
  readonly sqlite: SqliteDb;
  readonly db: BetterSQLite3Database<typeof schema>;
  readonly dbPath: string;
  readonly attachmentsDir: string;
  /** Root of the application-managed library path (files the application keeps for the user: pasted text, restored media). */
  readonly managedLibraryDir: string;
  /** Root of the works partition: `<medium>/<title>/{截图,录音,粗剪,导出}` (A-79). */
  readonly worksDir: string;
  readonly crashAt?: string;
  readonly options: DrizzleStoreOptions;
  /** Set when this open moved the library to a newer schema; `from` is the version it had. */
  migration: { from: number; to: number; coversImported: number; locations?: { inLibrary: number; managed: number; outside: number }; workspace?: WorkspaceMigration; agentMedia?: AgentMediaMigration; virtualEntry?: VirtualEntryMigration; ownership?: OwnershipMigration; mediaTags?: MediaTagsMigration; videoClips?: VideoClipsMigration; acquisitionV22?: AcquisitionV22Migration } | null = null;
  private closed = false;
  private listeners: Array<(event: { type: string; payload: Record<string, unknown>; seq: number }) => void> = [];

  constructor(options: DrizzleStoreOptions) {
    this.options = options;
    fs.mkdirSync(options.profileDir, { recursive: true });
    this.attachmentsDir = options.attachmentsDir ?? path.join(options.profileDir, "attachments");
    fs.mkdirSync(this.attachmentsDir, { recursive: true });
    this.managedLibraryDir = path.join(options.resourcesDir ?? path.join(options.profileDir, "resources"), "library");
    this.worksDir = options.worksDir ?? path.join(options.profileDir, "works");
    this.dbPath = path.join(options.profileDir, "manga.sqlite");
    this.crashAt = options.crashAt;
    this.sqlite = new Database(this.dbPath);
    try {
      this.sqlite.pragma("busy_timeout = 5000");
      this.sqlite.pragma("foreign_keys = ON");
      this.sqlite.pragma("journal_mode = WAL");
      this.migrate();
      this.compactAfterMediaMove();
      this.finishFileMoves();
    } catch (error) {
      if (this.sqlite.open) this.sqlite.close();
      throw error;
    }
    this.db = drizzle(this.sqlite, { schema });
  }

  private migrate(): void {
    const hasMeta = this.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_meta'").get() as { name: string } | undefined;
    const existingVersion = hasMeta
      ? Number((this.sqlite.prepare("SELECT value FROM schema_meta WHERE key='schemaVersion'").get() as { value?: string } | undefined)?.value ?? 0)
      : 0;
    if (existingVersion > PRODUCT_SCHEMA_VERSION) {
      this.sqlite.close();
      throw new MangaError("API_INCOMPATIBLE", "data schema is newer than this application; restore a compatible backup");
    }
    if (existingVersion > 0 && existingVersion < PRODUCT_SCHEMA_VERSION) {
      this.sqlite.pragma("wal_checkpoint(FULL)");
      const backupPath = `${this.dbPath}.premigrate-v${existingVersion}`;
      if (!fs.existsSync(backupPath)) this.copyForBackup(backupPath);
    }
    // DDL and version publication must recover together after process interruption.
    this.sqlite.transaction(() => {
      this.sqlite.exec(BASE_SCHEMA_SQL);
      if (existingVersion < 2) this.sqlite.exec(V2_SCHEMA_SQL);
      if (existingVersion < 3) this.sqlite.exec(V3_SCHEMA_SQL);
      if (existingVersion < 4) this.sqlite.exec(V4_SCHEMA_SQL);
      if (existingVersion < 5) this.sqlite.exec(V5_SCHEMA_SQL);
      if (existingVersion < 6) this.sqlite.exec(V6_SCHEMA_SQL);
      if (existingVersion < 7) this.sqlite.exec(V7_SCHEMA_SQL);
      let coversImported = 0;
      if (existingVersion < 8) {
        this.sqlite.exec(V8_SCHEMA_SQL);
        coversImported = this.importCoverFiles().imported;
      }
      if (existingVersion < 9) this.sqlite.exec(V9_SCHEMA_SQL);
      this.sqlite.exec(V9_CREATIVE_SQL);
      let locations: { inLibrary: number; managed: number; outside: number } | undefined;
      if (existingVersion < 10) {
        this.sqlite.exec(V10_SCHEMA_SQL);
        this.sqlite.exec(V10_TABLES_SQL);
        locations = this.convertLocations();
      }
      this.sqlite.exec(V10_TABLES_SQL);
      if (existingVersion < 11) {
        this.sqlite.exec(V11_SCHEMA_SQL);
        // A library that already had files in the folders of its works has them put where the new rules say after the start (A-88); a new one has nothing to settle.
        this.sqlite.prepare("INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('workLayout', ?)").run(existingVersion > 0 ? "pending" : "settled");
      }
      this.sqlite.exec(V11_TABLES_SQL);
      // The progress table is rebuilt before the view over it exists; the saved tabs and the conversations are converted once the new tables are there.
      if (existingVersion < 12) this.sqlite.exec(V12_SCHEMA_SQL);
      this.sqlite.exec(V12_TABLES_SQL);
      const workspace = existingVersion < 12 ? migrateWorkspace(this.sqlite) : undefined;
      // v13: the frozen pictures of Agent tasks move out of the snapshots into one copy per content; the hashes are checked before and after.
      if (existingVersion < 13) this.sqlite.exec(V13_SCHEMA_SQL);
      this.sqlite.exec(V13_TABLES_SQL);
      const agentMedia = existingVersion > 0 && existingVersion < 13 ? migrateAgentMedia(this.sqlite, () => this.maybeCrash("agent-media-batch")) : undefined;
      this.sqlite.exec(V14_TABLES_SQL);
      this.sqlite.exec(V15_TABLES_SQL);
      this.sqlite.exec(V16_TABLES_SQL);
      if (existingVersion < 16) {
        this.migrateV16Dictionary();
      }
      // v17: provider accounts and the use of their services.
      if (existingVersion < 17) {
        // Only the columns that are missing: a library rebuilt from a newer one (as the older migrations' tests make them) may have them already.
        const columns = new Set((this.sqlite.prepare("PRAGMA table_info(provider_connections)").all() as Array<{ name: string }>).map((col) => col.name));
        for (const column of ["account_id", "provider_model"]) if (!columns.has(column)) this.sqlite.exec(`ALTER TABLE provider_connections ADD COLUMN ${column} TEXT`);
        this.sqlite.exec(V17_SCHEMA_SQL);
      }
      this.sqlite.exec(V17_TABLES_SQL);
      // v18: virtual-entry coordinate columns, preference/offset/session-ref tables, and legacy bound session conversion.
      if (existingVersion < 18) {
        ensureV18Columns(this.sqlite);
      }
      this.sqlite.exec(V18_TABLES_SQL);
      const virtualEntry = existingVersion < 18 ? migrateV18(this.sqlite, existingVersion > 0) : undefined;
      // v19: unify project conversation ownership (A-152, A-157).
      const ownership = existingVersion > 0 && existingVersion < 19 ? migrateV19(this.sqlite) : undefined;
      // v20: screenshot & recording tags (`tags_json`, A-154, #192).
      const mediaTags = existingVersion < 20 ? ensureV20Columns(this.sqlite) : undefined;
      // v21: standalone video clip pool (`video_clips`).
      const videoClips = existingVersion < 21 ? ensureV21VideoClips(this.sqlite) : undefined;
      // v22: acquisition work linking, external source provenance, and download queue position (#253).
      const acquisitionV22 = existingVersion < 22 ? ensureV22AcquisitionColumns(this.sqlite) : undefined;
      this.maybeCrash("migration-before-version");
      this.sqlite.prepare("INSERT OR IGNORE INTO schema_meta(key, value) VALUES (?, ?)").run("schemaVersion", String(PRODUCT_SCHEMA_VERSION));
      this.sqlite.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schemaVersion'").run(String(PRODUCT_SCHEMA_VERSION));
      if (existingVersion > 0 && existingVersion < PRODUCT_SCHEMA_VERSION) this.migration = { from: existingVersion, to: PRODUCT_SCHEMA_VERSION, coversImported, ...(locations ? { locations } : {}), ...(workspace ? { workspace } : {}), ...(agentMedia ? { agentMedia } : {}), ...(virtualEntry ? { virtualEntry } : {}), ...(ownership ? { ownership } : {}), ...(mediaTags ? { mediaTags } : {}), ...(videoClips ? { videoClips } : {}), ...(acquisitionV22 ? { acquisitionV22 } : {}) };
    })();
  }

  private migrateV16Dictionary(): void {
    const columns = new Set(
      (this.sqlite.prepare("PRAGMA table_info(dictionary_terms)").all() as Array<{ name: string }>).map((col) => col.name),
    );
    if (!columns.has("category")) {
      this.sqlite.exec("ALTER TABLE dictionary_terms ADD COLUMN category TEXT NOT NULL DEFAULT 'other'");
    }
    if (!columns.has("disabled")) {
      this.sqlite.exec("ALTER TABLE dictionary_terms ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0");
    }
    if (!columns.has("blocked_json")) {
      this.sqlite.exec("ALTER TABLE dictionary_terms ADD COLUMN blocked_json TEXT NOT NULL DEFAULT '[]'");
    }
    this.sqlite.exec(V16_BACKFILL_SQL);
  }

  /**
   * The base64 text the v13 migration took out of the snapshots leaves free pages behind; they are given back once, after the migration's transaction
   * (VACUUM cannot run inside one). A failure here (not enough room for the copy VACUUM makes, say) is harmless: the free pages are reused later.
   */
  private compactAfterMediaMove(): void {
    if (!this.migration?.agentMedia?.runs) return;
    try {
      this.sqlite.pragma("wal_checkpoint(TRUNCATE)");
      this.sqlite.exec("VACUUM");
    } catch { /* kept as it is */ }
  }

  copyForBackup(backupPath: string): void {
    copyDatabaseForBackup(this.sqlite, backupPath);
  }

  /** The application-managed library path row (`managed = 1`); created the first time something is kept for the user. */
  ensureManagedLibraryPath(): { id: string; path: string } {
    const row = this.sqlite.prepare("SELECT id, path FROM library_paths WHERE managed = 1").get() as { id: string; path: string } | undefined;
    if (row) {
      if (row.path !== this.managedLibraryDir) this.sqlite.prepare("UPDATE library_paths SET path = ? WHERE id = ?").run(this.managedLibraryDir, row.id);
      fs.mkdirSync(this.managedLibraryDir, { recursive: true });
      return { id: row.id, path: this.managedLibraryDir };
    }
    const id = createId("lpath");
    fs.mkdirSync(this.managedLibraryDir, { recursive: true });
    this.sqlite.prepare("INSERT INTO library_paths(id, path, media_kind, auto_scan, created_at, managed) VALUES (?,?,?,0,?,1)").run(id, this.managedLibraryDir, "novel", new Date().toISOString());
    return { id, path: this.managedLibraryDir };
  }

  /**
   * v10: every file location becomes a library path plus a path inside it (A-80). A file under a library path keeps pointing at the same
   * file; a copy the application kept in the attachments partition gets a place in the managed library path (the copy itself is made by
   * `finishFileMoves`, and the old file is left where it is so the pre-migration backup still works); a file under no library path is
   * outside the library and keeps its old path only as text.
   */
  private convertLocations(): { inLibrary: number; managed: number; outside: number } {
    const caseless = process.platform === "win32";
    const key = (value: string) => (caseless ? path.resolve(value).toLowerCase() : path.resolve(value));
    const roots = (this.sqlite.prepare("SELECT id, path FROM library_paths WHERE managed = 0").all() as Array<{ id: string; path: string }>)
      .map((row) => ({ id: row.id, root: path.resolve(row.path), key: key(row.path) }))
      .sort((a, b) => b.key.length - a.key.length);
    const rows = this.sqlite.prepare("SELECT id, relative_path, hosted FROM file_locations").all() as Array<{ id: string; relative_path: string; hosted: number }>;
    const update = this.sqlite.prepare("UPDATE file_locations SET library_path_id = ?, relative_path = ?, legacy_path = ? WHERE id = ?");
    const journal = this.sqlite.prepare("INSERT INTO file_moves(id, kind, from_path, to_path, state, created_at) VALUES (?,?,?,?,'pending',?)");
    const now = new Date().toISOString();
    const counts = { inLibrary: 0, managed: 0, outside: 0 };
    let managedId: string | undefined;
    for (const row of rows) {
      const old = row.relative_path;
      if (row.hosted === 1) {
        managedId ??= this.ensureManagedLibraryPath().id;
        const name = path.basename(old);
        update.run(managedId, name, old, row.id);
        journal.run(createId("mv"), "managed-copy", old, path.join(this.managedLibraryDir, name), now);
        counts.managed += 1;
        continue;
      }
      const at = key(old);
      const root = roots.find((item) => at === item.key || at.startsWith(item.key.endsWith(path.sep) ? item.key : item.key + path.sep));
      if (root) {
        const rel = path.relative(root.root, path.resolve(old)).split(path.sep).join("/") || ".";
        update.run(root.id, rel, null, row.id);
        counts.inLibrary += 1;
      } else {
        update.run(null, path.basename(old) || old, old, row.id);
        counts.outside += 1;
      }
    }
    return counts;
  }

  /**
   * Finish the copies the journal still holds. A copy is verified by size before the row is marked done, a half-written copy is replaced,
   * and one that cannot be made stays pending with the reason, so the next start tries again. Originals are never removed here.
   */
  finishFileMoves(): { done: number; pending: number } {
    const rows = this.sqlite.prepare("SELECT id, from_path, to_path FROM file_moves WHERE state = 'pending' AND kind = 'managed-copy' ORDER BY created_at, rowid").all() as Array<{ id: string; from_path: string; to_path: string }>;
    let done = 0;
    for (const row of rows) {
      try {
        const source = fs.statSync(row.from_path, { throwIfNoEntry: false });
        const target = fs.statSync(row.to_path, { throwIfNoEntry: false });
        if (!source && target) {
          this.sqlite.prepare("UPDATE file_moves SET state = 'done', done_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
          done += 1;
          continue;
        }
        if (!source) throw new Error("the file to copy is missing");
        if (!target || target.size !== source.size) {
          fs.mkdirSync(path.dirname(row.to_path), { recursive: true });
          const part = `${row.to_path}.part`;
          fs.copyFileSync(row.from_path, part);
          if (fs.statSync(part).size !== source.size) throw new Error("the copy is not the size of the original");
          fs.renameSync(part, row.to_path);
        }
        this.sqlite.prepare("UPDATE file_moves SET state = 'done', done_at = ?, error = NULL WHERE id = ?").run(new Date().toISOString(), row.id);
        done += 1;
      } catch (error) {
        this.sqlite.prepare("UPDATE file_moves SET error = ? WHERE id = ?").run(error instanceof Error ? error.message : String(error), row.id);
      }
      this.maybeCrash("after-file-copy");
    }
    return { done, pending: rows.length - done };
  }

  /**
   * v7 kept authoritative cover pictures as files in the attachments partition. v8 keeps them in the image table, so a
   * backup is one file. Each file is read, hashed and compared with the hash recorded when it was saved; a file that is
   * missing or no longer matches stays a file reference (the cover service still reads it) instead of being imported
   * wrongly. The files themselves are left where they are: they stop being referenced by the rows that were imported, and the
   * inventory reports unreferenced attachment files for the user to clean.
   */
  private importCoverFiles(): { imported: number; kept: number } {
    const rows = this.sqlite.prepare("SELECT id, content_hash, media_type, width, height, bytes, file_name, created_at FROM covers WHERE area = 'attachments' AND image_hash IS NULL").all() as Array<{
      id: string; content_hash: string; media_type: string; width: number | null; height: number | null; bytes: number; file_name: string; created_at: string;
    }>;
    let imported = 0;
    let kept = 0;
    const insert = this.sqlite.prepare("INSERT OR IGNORE INTO images(hash, media_type, width, height, bytes, payload, source_url, fetched_at, created_at) VALUES (?,?,?,?,?,?,NULL,NULL,?)");
    const link = this.sqlite.prepare("UPDATE covers SET image_hash = ?, area = 'images' WHERE id = ?");
    for (const row of rows) {
      const file = path.join(this.attachmentsDir, row.file_name);
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(file);
      } catch {
        kept += 1;
        continue;
      }
      if (createHash("sha256").update(bytes).digest("hex") !== row.content_hash) {
        kept += 1;
        continue;
      }
      insert.run(row.content_hash, row.media_type, row.width, row.height, bytes.length, bytes, row.created_at);
      link.run(row.content_hash, row.id);
      imported += 1;
    }
    return { imported, kept };
  }

  onEvent(listener: (event: { type: string; payload: Record<string, unknown>; seq: number }) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((item) => item !== listener);
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.sqlite.close();
  }

  loadIdempotent(key: string): CommandResult | undefined {
    const row = this.sqlite.prepare("SELECT result_json FROM operations WHERE idempotency_key = ?").get(key) as { result_json: string } | undefined;
    if (!row) return undefined;
    return JSON.parse(row.result_json) as CommandResult;
  }

  unpublishedEvents(): Array<{ seq: number; type: string; payload: Record<string, unknown> }> {
    const rows = this.sqlite.prepare("SELECT seq, type, payload_json FROM domain_events WHERE published_at IS NULL ORDER BY seq").all() as Array<{
      seq: number;
      type: string;
      payload_json: string;
    }>;
    return rows.map((row) => ({ seq: row.seq, type: row.type, payload: JSON.parse(row.payload_json) as Record<string, unknown> }));
  }

  replayUnpublished(): void {
    for (const event of this.unpublishedEvents()) {
      for (const listener of this.listeners) listener(event);
      this.sqlite.prepare("UPDATE domain_events SET published_at = ? WHERE seq = ?").run(new Date().toISOString(), event.seq);
    }
  }

  maybeCrash(stage: string): void {
    if (this.crashAt && this.crashAt === stage) process.exit(99);
  }

  commit(input: CommitInput): { seqs: number[] } {
    this.maybeCrash("after-validate-before-tx");
    if (input.idempotencyKey) {
      const existing = this.loadIdempotent(input.idempotencyKey);
      if (existing) return { seqs: [] };
    }
    const seqs: number[] = [];
    const now = new Date().toISOString();
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.maybeCrash("in-tx-before-commit");
      for (const mutation of input.mutations) {
        this.sqlite.prepare(mutation.sql).run(...(mutation.params ?? []));
      }
      for (const event of input.events) {
        const eventId = createId("evt");
        this.sqlite.prepare("INSERT INTO domain_events(event_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)").run(eventId, event.type, JSON.stringify(event.payload), now);
        const row = this.sqlite.prepare("SELECT seq FROM domain_events WHERE event_id = ?").get(eventId) as { seq: number };
        seqs.push(row.seq);
      }
      if (input.idempotencyKey) {
        const result: CommandResult = { status: "ok", value: input.result ?? { ok: true } };
        this.sqlite.prepare("INSERT INTO operations(idempotency_key, command_id, result_json, committed_at) VALUES (?, ?, ?, ?)").run(
          input.idempotencyKey,
          input.commandId ?? "unknown",
          JSON.stringify(result),
          now,
        );
      }
      this.sqlite.exec("COMMIT");
    } catch (error) {
      try {
        this.sqlite.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw error;
    }
    this.maybeCrash("after-commit-before-events");
    for (const seq of seqs) {
      const row = this.sqlite.prepare("SELECT type, payload_json FROM domain_events WHERE seq = ?").get(seq) as { type: string; payload_json: string };
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      for (const listener of this.listeners) {
        try { listener({ type: row.type, payload, seq }); } catch { /* keep publishing remaining listeners/events */ }
      }
      this.sqlite.prepare("UPDATE domain_events SET published_at = ? WHERE seq = ?").run(now, seq);
    }
    this.maybeCrash("after-events");
    return { seqs };
  }

  search(query: SearchQuery): SearchHit[] {
    const limit = query.limit ?? 20;
    const match = matchQuery(query.text);
    if (!match) return [];
    const filters = ["s.ngrams MATCH ?"];
    const params: Array<string | number> = [match];
    for (const [column, values] of [["resource_id", query.readAllowlist], ["resource_id", query.resourceIds], ["kind", query.kinds]] as const) {
      if (values === undefined) continue;
      if (!values.length) return [];
      filters.push(`s.${column} IN (${values.map(() => "?").join(",")})`);
      params.push(...values);
    }
    const rows = this.sqlite.prepare(`SELECT s.fragment_id AS fragment_id, s.kind AS kind, s.resource_id AS resource_id, s.text AS text, f.object_id AS object_id, f.resource_revision_id AS resource_revision_id, f.locator_json AS locator_json
      FROM search_idx s LEFT JOIN text_fragments f ON f.id = s.fragment_id WHERE ${filters.join(" AND ")} LIMIT ?`).all(...params, limit) as Array<{
      fragment_id: string;
      kind: SearchHit["kind"];
      resource_id?: string;
      text: string;
      object_id?: string | null;
      resource_revision_id?: string | null;
      locator_json?: string | null;
    }>;
    return rows.slice(0, limit).map((row) => {
      const locator = row.locator_json ? JSON.parse(row.locator_json) as SearchHit["locator"] : null;
      return {
        fragmentId: row.fragment_id,
        resourceId: row.resource_id || undefined,
        objectId: row.object_id || undefined,
        revisionId: row.resource_revision_id || undefined,
        kind: row.kind,
        text: row.text,
        score: 1,
        locator,
      };
    });
  }

  indexFragment(input: {
    id: string;
    resourceId?: string;
    objectId?: string;
    kind: SearchHit["kind"];
    text: string;
    locator?: unknown;
    resourceRevisionId?: string;
    partId?: string;
    start?: number;
    end?: number;
    /** Skip the existing-id check when the caller just minted a fresh fragment id. */
    fresh?: boolean;
  }): Mutation[] {
    const ngrams = ngramsFor(input.text);
    // `search_idx.fragment_id` is UNINDEXED in FTS5, so an unconditional DELETE scans the whole index per chunk (O(N^2) on large imports).
    // Check the indexed `text_fragments` primary key first and only emit DELETE when replacing an existing fragment.
    const exists = !input.fresh && Boolean(this.sqlite.prepare("SELECT 1 FROM text_fragments WHERE id = ?").get(input.id));
    const mutations: Mutation[] = [
      {
        sql: `INSERT OR REPLACE INTO text_fragments(id, resource_id, object_id, kind, text, ngrams, locator_json, resource_revision_id, part_id, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          input.id,
          input.resourceId ?? null,
          input.objectId ?? null,
          input.kind,
          input.text,
          ngrams,
          JSON.stringify(input.locator ?? null),
          input.resourceRevisionId ?? null,
          input.partId ?? null,
          input.start ?? null,
          input.end ?? null,
        ],
      },
    ];
    if (exists) {
      mutations.push({
        sql: `DELETE FROM search_idx WHERE fragment_id = ?`,
        params: [input.id],
      });
    }
    mutations.push({
      sql: `INSERT INTO search_idx(fragment_id, kind, resource_id, text, ngrams) VALUES (?, ?, ?, ?, ?)`,
      params: [input.id, input.kind, input.resourceId ?? "", input.text, ngrams],
    });
    return mutations;
  }

  /** Index every code-point window so a tail past the first chunk remains searchable. */
  indexTextChunks(input: {
    resourceId?: string;
    objectId?: string;
    resourceRevisionId?: string;
    partId?: string;
    representationId?: string;
    kind: SearchHit["kind"];
    text: string;
    size?: number;
    /** Code-point offset of `text` inside the part, so a later batch keeps locators aligned. */
    startOffset?: number;
  }): Mutation[] {
    const mutations: Mutation[] = [];
    for (const chunk of codePointChunks(input.text, input.size ?? 4000, input.startOffset ?? 0)) {
      mutations.push(...this.indexFragment({
        id: createId("frag"),
        resourceId: input.resourceId,
        objectId: input.objectId,
        resourceRevisionId: input.resourceRevisionId,
        partId: input.partId,
        start: chunk.start,
        end: chunk.end,
        kind: input.kind,
        text: chunk.slice,
        fresh: true,
        locator: input.partId && input.representationId ? {
          kind: "text",
          partId: input.partId,
          representationId: input.representationId,
          range: { start: chunk.start, end: chunk.end },
        } : undefined,
      }));
    }
    return mutations;
  }

  rebuildSearchIndex(): { fragments: number } {
    const revisions = this.sqlite.prepare(`SELECT r.id, r.resource_id, r.payload_json FROM resource_revisions r
      WHERE r.rowid = (SELECT r2.rowid FROM resource_revisions r2 WHERE r2.resource_id = r.resource_id ORDER BY r2.created_at DESC, r2.rowid DESC LIMIT 1)`).all() as Array<{ id: string; resource_id: string; payload_json: string }>;
    const resources = this.sqlite.prepare("SELECT id, title, aliases_json FROM resources").all() as Array<{ id: string; title: string; aliases_json: string }>;
    const notes = this.sqlite.prepare("SELECT id, payload_json, json_extract(scope_json, '$.resourceId') AS scope_resource_id FROM content_objects WHERE type = 'notes.document' AND deleted_at IS NULL").all() as Array<{ id: string; payload_json: string; scope_resource_id: string | null }>;
    const noteResources = this.sqlite.prepare(`SELECT r.from_object_id AS objectId, a.resource_id AS resourceId
      FROM refs r JOIN anchors a ON a.id = r.to_id WHERE r.to_kind = 'anchor'`).all() as Array<{ objectId: string; resourceId: string }>;
    const noteResource = new Map(noteResources.map((row) => [row.objectId, row.resourceId]));

    const insertFragment = this.sqlite.prepare(`INSERT OR REPLACE INTO text_fragments(id, resource_id, object_id, kind, text, ngrams, locator_json, resource_revision_id, part_id, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertSearch = this.sqlite.prepare(`INSERT INTO search_idx(fragment_id, kind, resource_id, text, ngrams) VALUES (?, ?, ?, ?, ?)`);
    let fragments = 0;

    const writeFragment = (entry: {
      id: string;
      resourceId?: string;
      objectId?: string;
      kind: SearchHit["kind"];
      text: string;
      locator?: unknown;
      resourceRevisionId?: string;
      partId?: string;
      start?: number;
      end?: number;
    }) => {
      const ngrams = ngramsFor(entry.text);
      insertFragment.run(
        entry.id,
        entry.resourceId ?? null,
        entry.objectId ?? null,
        entry.kind,
        entry.text,
        ngrams,
        JSON.stringify(entry.locator ?? null),
        entry.resourceRevisionId ?? null,
        entry.partId ?? null,
        entry.start ?? null,
        entry.end ?? null,
      );
      insertSearch.run(entry.id, entry.kind, entry.resourceId ?? "", entry.text, ngrams);
      fragments += 1;
    };

    const writeChunks = (input: {
      resourceId?: string;
      objectId?: string;
      resourceRevisionId?: string;
      partId?: string;
      representationId?: string;
      kind: SearchHit["kind"];
      text: string;
    }) => {
      for (const chunk of codePointChunks(input.text, 4000, 0)) {
        writeFragment({
          id: createId("frag"),
          resourceId: input.resourceId,
          objectId: input.objectId,
          resourceRevisionId: input.resourceRevisionId,
          partId: input.partId,
          start: chunk.start,
          end: chunk.end,
          kind: input.kind,
          text: chunk.slice,
          locator: input.partId && input.representationId ? {
            kind: "text",
            partId: input.partId,
            representationId: input.representationId,
            range: { start: chunk.start, end: chunk.end },
          } : undefined,
        });
      }
    };

    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.sqlite.exec("DELETE FROM search_idx; DELETE FROM text_fragments;");
      for (const row of resources) {
        writeFragment({ id: createId("frag"), resourceId: row.id, kind: "title", text: row.title });
        const aliases = JSON.parse(row.aliases_json) as string[];
        for (const alias of aliases) {
          if (alias && alias !== row.title) writeFragment({ id: createId("frag"), resourceId: row.id, kind: "alias", text: alias });
        }
      }
      for (const revision of revisions) {
        const payload = JSON.parse(revision.payload_json) as { normalized?: string; parts?: Array<{ id?: string; normalized?: string }> };
        const parts = payload.parts?.length ? payload.parts : [{ id: "body", normalized: payload.normalized ?? "" }];
        for (const part of parts) {
          writeChunks({
            resourceId: revision.resource_id,
            resourceRevisionId: revision.id,
            partId: part.id || "body",
            representationId: revision.id,
            kind: "body",
            text: part.normalized ?? "",
          });
        }
      }
      for (const note of notes) {
        const payload = JSON.parse(note.payload_json) as { blocks?: Array<{ id?: string; text?: string }> };
        const resourceId = noteResource.get(note.id) ?? note.scope_resource_id ?? undefined;
        for (const block of payload.blocks ?? []) {
          writeChunks({
            objectId: note.id,
            resourceId,
            partId: block.id || "block",
            representationId: note.id,
            kind: "note",
            text: block.text ?? "",
          });
        }
      }
      this.sqlite.exec("COMMIT");
    } catch (error) {
      try { this.sqlite.exec("ROLLBACK"); } catch { /* ignore */ }
      throw error;
    }
    return { fragments };
  }

  counts(): Record<string, number> {
    const tables = ["resources", "content_objects", "anchors", "refs", "capture_sessions"];
    const result: Record<string, number> = {};
    for (const table of tables) {
      result[table] = Number((this.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    }
    return result;
  }

  getMeta(key: string): string | undefined {
    return (this.sqlite.prepare("SELECT value FROM schema_meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  setMeta(key: string, value: string): void {
    this.sqlite.prepare("INSERT INTO schema_meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }
}

function* codePointChunks(text: string, size: number, startOffset: number): Generator<{ start: number; end: number; slice: string }> {
  let index = 0;
  let start = startOffset;
  while (index < text.length) {
    let count = 0;
    let cursor = index;
    while (cursor < text.length && count < size) {
      const code = text.codePointAt(cursor) ?? 0;
      cursor += code > 0xffff ? 2 : 1;
      count += 1;
    }
    const slice = text.slice(index, cursor);
    if (slice.length) {
      yield { start, end: start + count, slice };
    }
    if (cursor === index) break;
    index = cursor;
    start += count;
  }
}
