import { describe, expect, it } from "vitest";
import { exportLibraryPackage, previewLibraryPackage } from "../../packages/app-core/src/domain/library-package.ts";
import { startApp, tempProfile } from "../helpers/app.ts";

describe("package preview", () => {
  it("previews a package with reading progress and identifies the exact conflict", async () => {
    const { app, actor, grant } = await startApp();
    try {
      const book = await app.call(actor, { commandId: "library.importDocument", idempotencyKey: "progress-book", input: { title: "进度合成书", format: "txt", bytes: [...new TextEncoder().encode("合成正文")] } }, grant.handle);
      expect(book.status).toBe("ok");
      const { resourceId, revisionId } = book.value!;
      app.store.sqlite.prepare("INSERT INTO progress(resource_id, resource_revision_id, last_locator_json, consumed_ranges_json, completion_state, last_interaction_at) VALUES (?,?,?,?,?,?)")
        .run(resourceId, revisionId, null, "[]", "in_progress", new Date().toISOString());
      const destination = tempProfile();
      exportLibraryPackage(app.store, destination);
      const preview = previewLibraryPackage(app.store, destination);
      expect(preview.conflicts).toContainEqual(expect.objectContaining({ kind: "progress", id: `${resourceId}:${revisionId}` }));
      app.store.sqlite.prepare("DELETE FROM progress").run();
      expect(previewLibraryPackage(app.store, destination).conflicts.some((row) => row.kind === "progress")).toBe(false);
    } finally { app.close(); }
  });
});
