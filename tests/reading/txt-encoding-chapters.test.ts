import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MangaError, NORMALIZATION_V1 } from "@manga/contracts";
import {
  TEXT_ENCODINGS,
  decodeTextBuffer,
  mapLegacyBodyRange,
  matchTxtHeading,
  migrateLegacyBodyConsumed,
  parseDocument,
  parseTextBytes,
  sniffFormat,
  splitTxtChapters,
  type ResolvedTextEncoding,
  type TextEncoding,
} from "@manga/app-core";
import { startApp, tempProfile } from "../helpers/app.ts";
import { inLibrary } from "../helpers/samples.ts";

/** Build a deterministic GBK/GB18030 2-byte reverse table directly from Node's built-in WHATWG TextDecoder. */
const GBK_TABLE = (() => {
  const decoder = new TextDecoder("gb18030");
  const table = new Map<string, [number, number]>();
  const pair = new Uint8Array(2);
  for (let b1 = 0x81; b1 <= 0xfe; b1 += 1) {
    pair[0] = b1;
    for (let b2 = 0x40; b2 <= 0xfe; b2 += 1) {
      if (b2 === 0x7f) continue;
      pair[1] = b2;
      const ch = decoder.decode(pair);
      if (ch.length === 1 && ch !== "\ufffd" && !table.has(ch)) table.set(ch, [b1, b2]);
    }
  }
  return table;
})();

function encodeGbk(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) {
      bytes.push(code);
      continue;
    }
    const pair = GBK_TABLE.get(ch);
    if (!pair) throw new Error(`Character not representable in 2-byte GBK fixture encoder: ${ch}`);
    bytes.push(pair[0], pair[1]);
  }
  return Uint8Array.from(bytes);
}

function encodeUtf16Le(text: string, withBom = true): Uint8Array {
  const body = Buffer.from(text, "utf16le");
  return withBom ? Uint8Array.from([0xff, 0xfe, ...body]) : new Uint8Array(body);
}

function encodeUtf16Be(text: string, withBom = true): Uint8Array {
  const le = Buffer.from(text, "utf16le");
  const be = Buffer.allocUnsafe(le.length);
  for (let i = 0; i < le.length; i += 2) {
    be[i] = le[i + 1]!;
    be[i + 1] = le[i]!;
  }
  return withBom ? Uint8Array.from([0xfe, 0xff, ...be]) : new Uint8Array(be);
}

describe("TXT encoding detection and decoding (#125)", () => {
  it("supports UTF-8, UTF-8 BOM, UTF-16LE/BE BOM, GB18030 BOM, and GBK/GB18030 fallback", async () => {
    expect(TEXT_ENCODINGS).toEqual(["auto", "utf-8", "utf-16le", "utf-16be", "gb18030", "gbk"]);
    const sample = "第一章 启程\r\n少年背起行囊，踏上远行之路。\r\n\r\n第二章 渡口\r\n渡口的风带着雨意。";

    // Plain UTF-8
    const utf8 = parseTextBytes(new TextEncoder().encode(sample));
    expect(utf8.traits.encoding).toBe("utf-8");
    expect(utf8.traits.bom).toBe(false);
    expect(utf8.parts).toHaveLength(2);

    // UTF-8 with BOM
    const utf8Bom = parseTextBytes(new TextEncoder().encode(`\uFEFF${sample}`));
    expect(utf8Bom.traits.encoding).toBe("utf-8");
    expect(utf8Bom.traits.bom).toBe(true);
    expect(utf8Bom.parts[0]?.normalized.startsWith("第一章 启程\n")).toBe(true);

    // UTF-16LE with BOM (via parseDocument auto format sniffing)
    const utf16leBytes = encodeUtf16Le(sample, true);
    expect(sniffFormat(utf16leBytes)).toBe("txt");
    const utf16le = await parseDocument(utf16leBytes, { format: "auto" });
    expect(utf16le.traits.encoding).toBe("utf-16le");
    expect(utf16le.traits.bom).toBe(true);
    expect(utf16le.parts).toHaveLength(2);
    expect(utf16le.parts[1]?.normalized).toContain("渡口的风带着雨意。");

    // UTF-16BE with BOM (including ASCII newlines that introduce 0x00 high bytes)
    const utf16beBytes = encodeUtf16Be(`Chapter 1\nHello world\n\nChapter 2\n${sample}`, true);
    expect(sniffFormat(utf16beBytes)).toBe("txt");
    const utf16be = await parseDocument(utf16beBytes, { format: "auto" });
    expect(utf16be.traits.encoding).toBe("utf-16be");
    expect(utf16be.traits.bom).toBe(true);
    expect(utf16be.parts.length).toBeGreaterThanOrEqual(2);
    expect(utf16be.parts.map((p) => p.normalized).join("\n")).toContain("少年背起行囊");

    // GBK / GB18030 without BOM (including GBK-only characters 镕 / 喆)
    const gbkNovel = "第一章 镕铸\r\n朱喆站在城门下，看着远方的灯火。\r\n\r\n第二章 夜航\r\n江面升起薄雾。";
    const gbkBytes = encodeGbk(gbkNovel);
    const gbkParsed = await parseDocument(gbkBytes, { format: "auto" });
    expect(gbkParsed.format).toBe("txt");
    expect(gbkParsed.traits.encoding).toBe("gb18030");
    expect(gbkParsed.traits.bom).toBe(false);
    expect(gbkParsed.toc.map((item) => item.label)).toEqual(["第一章 镕铸", "第二章 夜航"]);
    expect(gbkParsed.parts[0]?.normalized).toContain("朱喆站在城门下");

    // GB18030 with 4-byte BOM (84 31 95 33) and 4-byte supplementary character (90 30 81 30 -> U+10000)
    const gb18030With4Byte = Uint8Array.from([0x84, 0x31, 0x95, 0x33, ...encodeGbk("正文"), 0x90, 0x30, 0x81, 0x30]);
    const decoded4Byte = decodeTextBuffer(gb18030With4Byte);
    expect(decoded4Byte).toEqual({ text: "正文\u{10000}", bom: true, encoding: "gb18030" satisfies ResolvedTextEncoding });
  });

  it("honors explicit encoding selection and rejects invalid bytes in Chinese without replacing characters", () => {
    const gbkBytes = encodeGbk("第一章 测试\n正文内容。");

    // Explicit utf-8 rejects GBK bytes rather than silently guessing or replacing bytes
    expect(() => parseTextBytes(gbkBytes, "utf-8" satisfies TextEncoding)).toThrowError(MangaError);
    try {
      parseTextBytes(gbkBytes, "utf-8");
    } catch (error) {
      expect(error).toBeInstanceOf(MangaError);
      expect((error as MangaError).code).toBe("VALIDATION_ERROR");
      expect((error as MangaError).message).toContain("UTF-8");
      expect((error as MangaError).message).toContain("手动选择");
    }

    // Explicit gbk / gb18030 / utf-16le / utf-16be without BOM all succeed
    expect(parseTextBytes(gbkBytes, "gbk").traits.encoding).toBe("gbk");
    expect(parseTextBytes(gbkBytes, "gb18030").traits.encoding).toBe("gb18030");
    expect(parseTextBytes(encodeUtf16Le("甲乙", false), "utf-16le")).toMatchObject({
      traits: { bom: false, encoding: "utf-16le" },
      parts: [{ id: "body", normalized: "甲乙" }],
    });
    expect(parseTextBytes(encodeUtf16Be("丙丁", false), "utf-16be")).toMatchObject({
      traits: { bom: false, encoding: "utf-16be" },
      parts: [{ id: "body", normalized: "丙丁" }],
    });

    // Invalid bytes in both UTF-8 and GB18030 throw localized Chinese VALIDATION_ERROR
    for (const invalid of [
      Uint8Array.from([0xff, 0x20, 0x20]),
      Uint8Array.from([0x81, 0x20]),
      Uint8Array.from([0xff, 0xfe, 0x41, 0x00, 0x42]), // odd-length UTF-16LE
      Uint8Array.from([0xef, 0xbb, 0xbf, 0xc4, 0xe3]), // UTF-8 BOM + GBK bytes
    ]) {
      expect(() => parseTextBytes(invalid)).toThrowError(MangaError);
      try {
        parseTextBytes(invalid);
      } catch (error) {
        expect((error as MangaError).code).toBe("VALIDATION_ERROR");
        expect((error as MangaError).message).toMatch(/UTF-8|GB18030|UTF-16/);
      }
    }

    // Empty buffer never crashes
    const empty = parseTextBytes(new Uint8Array(0));
    expect(empty.parts).toEqual([{ id: "body", normalized: "", kind: "text", parserVersion: "novel-parser-v1" }]);
    expect(empty.toc).toEqual([{ label: "正文", partId: "body" }]);
  });
});

describe("TXT auto-chapter splitting and false-positive guards (#125)", () => {
  it("splits Chinese web novels with preamble, volumes, numerals, and special sections", () => {
    const novel = [
      "书名：合成星海",
      "作者：测试者",
      "",
      "序章 启航",
      "船坞的探照灯依次熄灭。",
      "",
      "第一卷 苍穹之下",
      "本卷讲述初入星门的故事。",
      "",
      "\u3000\u3000第一章 星门",
      "星门在夜空中亮起。",
      "",
      "第2章：跃迁",
      "引擎发出低沉的嗡鸣。",
      "",
      "第１０章　风暴",
      "风暴逼近边缘星域。",
      "",
      "正文 第两百零五章 归途",
      "航标灯出现在舷窗外。",
      "",
      "【第206章】黎明",
      "新的一天开始了。",
      "",
      "卷二 暗流",
      "远方传来新的信号。",
      "",
      "第一回 雾中人",
      "雾气笼罩着港口。",
      "",
      "番外一 重逢",
      "十年后的港口依旧繁忙。",
      "",
      "尾声 归港",
      "一切归于平静。",
      "",
      "后记",
      "感谢阅读。",
    ].join("\n");

    const parsed = parseTextBytes(new TextEncoder().encode(novel));
    expect(parsed.traits.chaptered).toBe(true);
    expect(parsed.toc.map((item) => item.label)).toEqual([
      "前言",
      "序章 启航",
      "第一卷 苍穹之下",
      "第一章 星门",
      "第2章：跃迁",
      "第１０章　风暴",
      "正文 第两百零五章 归途",
      "【第206章】黎明",
      "卷二 暗流",
      "第一回 雾中人",
      "番外一 重逢",
      "尾声 归港",
      "后记",
    ]);
    expect(parsed.parts[0]).toMatchObject({ id: "ch-0", title: "前言", sourceOffset: 0 });
    expect(parsed.parts[0]?.normalized).toContain("书名：合成星海");
    expect(parsed.parts[3]).toMatchObject({ id: "ch-3", title: "第一章 星门" });
    expect(parsed.parts[3]?.normalized).toContain("星门在夜空中亮起。");
    expect(parsed.parts[parsed.parts.length - 1]).toMatchObject({ title: "后记" });
    expect(parsed.parts[parsed.parts.length - 1]?.normalized).toContain("感谢阅读。");
  });

  it("splits English novels with Prologue, Chapters (Arabic/Roman/Word), Part/Volume, and Epilogue", () => {
    const novel = [
      "Prologue: Before the Storm",
      "The harbor slept beneath grey clouds.",
      "",
      "Chapter 1 The Lighthouse",
      "A single lamp burned at the cliff edge.",
      "",
      "CHAPTER XII - The Crossing",
      "No ship had sailed this strait in twenty winters.",
      "",
      "Part Two: Ash and Salt",
      "Morning broke cold and clear.",
      "",
      "Epilogue",
      "Only the bells remembered their names.",
    ].join("\n");

    const parsed = parseTextBytes(new TextEncoder().encode(novel));
    expect(parsed.traits.chaptered).toBe(true);
    expect(parsed.toc.map((item) => item.label)).toEqual([
      "Prologue: Before the Storm",
      "Chapter 1 The Lighthouse",
      "CHAPTER XII - The Crossing",
      "Part Two: Ash and Salt",
      "Epilogue",
    ]);
    expect(parsed.parts.map((part) => part.id)).toEqual(["ch-1", "ch-2", "ch-3", "ch-4", "ch-5"]);
  });

  it("guards against dialogue, prose sentences, long lines, and TOC duplicate runs", () => {
    // False positives must all be rejected by matchTxtHeading
    const falsePositives = [
      "“第一章写得太好了！”",
      "「第二章什么时候更新？」",
      "『序章里的伏笔真多』",
      "\"Chapter 1 was great,\" she said.",
      "闭合样本第一章。chi-close-sel 开头标记。",
      "第一章。旧库里的正文，用来验证迁移后锚点仍然可以解析。",
      "第一章的时候他还没有离开村子",
      "第一章里他遇见了老船长",
      "第一节课老师点名了",
      "第一部电影的配乐很动人",
      "第一回见到这么大的雪",
      "引子还没点燃就被风吹灭了",
      "尾声渐行渐远",
      "Chapter 1 was the longest part of the whole book.",
      "Chapter 1\t\twas long",
      "Chapter 2 begins in winter",
      "Prologue ends before dawn.",
      "第一章 他喊道“别走！”",
      "第一章 启程\n第二行",
      `第一章 ${"这是一段超过六十个字的普通正文句子不会作为章节标题切分".repeat(3)}`,
    ];
    for (const line of falsePositives) {
      expect(matchTxtHeading(line), `should reject false positive: ${line}`).toBeNull();
    }

    // Valid compact titles (including no-space Chinese title, tabbed English title, and short exclamation) still pass
    expect(matchTxtHeading("第一章陨落的天才")?.heading).toBe("第一章陨落的天才");
    expect(matchTxtHeading("第52章 真的吗？")?.heading).toBe("第52章 真的吗？");
    expect(matchTxtHeading("Chapter 1\t\tThe Lighthouse")?.heading).toBe("Chapter 1\t\tThe Lighthouse");
    expect(matchTxtHeading("引子：雨夜")?.heading).toBe("引子：雨夜");
    expect(matchTxtHeading("楔子")?.heading).toBe("楔子");

    // Top-of-file Table of Contents block is NOT turned into duplicate empty chapters
    const withToc = [
      "目录",
      "第一章 开端",
      "第二章 旅途",
      "第三章 终局",
      "",
      "第一章 开端",
      "这里才是第一章的正文。他说：“第二章什么时候写？”",
      "",
      "第二章 旅途",
      "这里才是第二章的正文。第一节课很快就下课了。",
      "",
      "第三章 终局",
      "这里才是第三章的正文。",
    ].join("\n");
    const parsedWithToc = parseTextBytes(new TextEncoder().encode(withToc));
    expect(parsedWithToc.toc.map((item) => item.label)).toEqual([
      "前言",
      "第一章 开端",
      "第二章 旅途",
      "第三章 终局",
    ]);
    expect(parsedWithToc.parts[0]?.normalized).toContain("目录");
    expect(parsedWithToc.parts[1]?.normalized).toContain("这里才是第一章的正文");
    expect(parsedWithToc.parts[2]?.normalized).toContain("这里才是第二章的正文");
    expect(parsedWithToc.parts[3]?.normalized).toContain("这里才是第三章的正文");

    // Short-marker TOC ("第一章\n第二章") followed by titled body chapters ("第一章 开端\n...")
    const shortToc = [
      "第一章",
      "第二章",
      "",
      "第一章 开端",
      "正文一。",
      "",
      "第二章 终章",
      "正文二。",
    ].join("\n");
    const parsedShortToc = parseTextBytes(new TextEncoder().encode(shortToc));
    expect(parsedShortToc.toc.map((item) => item.label)).toEqual(["前言", "第一章 开端", "第二章 终章"]);
  });

  it("falls back cleanly to a single body part when no headings exist or headings exceed cap", () => {
    const plain = "这是一段没有章节标题的纯文本。\n第二行也是普通正文。\n“第一章真好看。”";
    const parsed = parseTextBytes(new TextEncoder().encode(plain));
    expect(parsed.traits.chaptered).toBe(false);
    expect(parsed.traits.chapters).toBe(0);
    expect(parsed.parts).toHaveLength(1);
    expect(parsed.parts[0]?.id).toBe("body");
    expect(parsed.toc).toEqual([{ label: "正文", partId: "body" }]);

    // Single heading at top with no preamble retains id: "body" while populating its heading title
    const singleChapter = "第一章 独章\n只有一章的正文。";
    const single = parseTextBytes(new TextEncoder().encode(singleChapter));
    expect(single.traits.chaptered).toBe(true);
    expect(single.parts).toHaveLength(1);
    expect(single.parts[0]).toMatchObject({ id: "body", title: "第一章 独章" });
    expect(single.toc).toEqual([{ label: "第一章 独章", partId: "body" }]);

    // Pathological >10,000 heading file falls back cleanly to single body part
    const hugeHeadings = Array.from({ length: 10_005 }, (_, i) => `第${i + 1}章\n正`).join("\n");
    const capped = splitTxtChapters(hugeHeadings, "novel-parser-v1");
    expect(capped.chaptered).toBe(false);
    expect(capped.parts).toHaveLength(1);
    expect(capped.parts[0]?.id).toBe("body");
  });

  it("maps legacy body code-point ranges and consumed ranges across split chapters accurately (including emoji)", () => {
    const text = "前言😀简介\n\n第一章 开端\n正文甲乙丙\n\n第二章 旅途\n正文丁戊己";
    const split = splitTxtChapters(text, "novel-parser-v1");
    expect(split.parts.map((p) => p.id)).toEqual(["ch-0", "ch-1", "ch-2"]);

    // Verify sourceOffset aligns with surrogate-pair code points ("😀" is 1 code point)
    const ch2 = split.parts[2]!;
    const ch2Start = ch2.sourceOffset!;
    expect(mapLegacyBodyRange(split.parts, { start: ch2Start + 6, end: ch2Start + 11 })).toEqual({
      partId: "ch-2",
      range: { start: 6, end: 11 },
    });
    // Out-of-bounds offset returns null rather than guessing
    expect(mapLegacyBodyRange(split.parts, { start: 99_999, end: 100_005 })).toBeNull();

    // Legacy consumed range spanning ch-0, ch-1, and into ch-2 splits cleanly per part
    const migrated = migrateLegacyBodyConsumed([{ partId: "body", start: 0, end: ch2Start + 8 }], split.parts);
    expect(migrated.map((r) => r.partId)).toEqual(["ch-0", "ch-1", "ch-2"]);
    expect(migrated[2]).toEqual({ partId: "ch-2", start: 0, end: 8 });
  });
});

describe("TXT encoding, chapter reading, and legacy migration integration (#125)", () => {
  it("imports GB18030 and UTF-8 chaptered novels, navigates across chapters, and computes progress", async () => {
    const { app, actor, grant, profileRoot } = await startApp({ useParseWorker: true });
    try {
      const folder = path.join(profileRoot, "novels");
      fs.mkdirSync(folder, { recursive: true });
      const novelText = [
        "序章 启程",
        "港口灯火通明，汽笛拉响。",
        "",
        "第一章 初入荒原",
        "荒原的风掠过草尖，带来远方的回声。",
        "",
        "第二章 归途微光",
        "微光从云层缝隙洒落，照亮了石桥。",
      ].join("\r\n");

      const gbkPath = path.join(folder, "gbk-novel.txt");
      fs.writeFileSync(gbkPath, encodeGbk(novelText));
      const gbkHandle = app.registerPath("file", inLibrary(app, gbkPath));
      const gbkImp = await app.call(actor, {
        commandId: "library.importDocument",
        idempotencyKey: "imp-gbk",
        input: { title: "合成网文GBK", pathHandle: gbkHandle, format: "auto" },
      }, grant.handle);
      expect(gbkImp.status, gbkImp.error?.message).toBe("ok");
      const resourceId = String(gbkImp.value?.resourceId);
      const revisionId = String(gbkImp.value?.revisionId);

      const read = await app.call(actor, {
        commandId: "library.read",
        idempotencyKey: "read-gbk",
        input: { resourceId },
      }, grant.handle);
      expect(read.status).toBe("ok");
      const doc = read.value as {
        traits: { encoding: string; chaptered: boolean };
        toc: Array<{ label: string; partId: string }>;
        parts: Array<{ id: string; title?: string; length: number }>;
        slice: { partId: string; text: string };
      };
      expect(doc.traits.encoding).toBe("gb18030");
      expect(doc.traits.chaptered).toBe(true);
      expect(doc.toc.map((t) => t.label)).toEqual(["序章 启程", "第一章 初入荒原", "第二章 归途微光"]);
      expect(doc.slice.partId).toBe("ch-1");
      expect(doc.slice.text).toContain("港口灯火通明");

      // Jump to chapter 3 ("ch-3") and save progress across chapters
      const ch3Slice = await app.call(actor, {
        commandId: "library.readSlice",
        idempotencyKey: "slice-ch3",
        input: { resourceId, revisionId, partId: "ch-3", start: 0, limit: 1200 },
      }, grant.handle);
      expect(ch3Slice.status).toBe("ok");
      expect(String((ch3Slice.value as { text: string }).text)).toContain("照亮了石桥");

      const ch3Len = doc.parts.find((p) => p.id === "ch-3")!.length;
      const saved = await app.call(actor, {
        commandId: "progress.set",
        idempotencyKey: "prog-ch3",
        input: {
          contextId: null,
          resourceId,
          resourceRevisionId: revisionId,
          consumed: true,
          locator: {
            kind: "text",
            partId: "ch-3",
            representationId: revisionId,
            normalizationVersion: NORMALIZATION_V1,
            range: { start: 0, end: Math.min(10, ch3Len) },
          },
        },
      }, grant.handle);
      expect(saved.status).toBe("ok");
      expect(Number((saved.value as { percent: number }).percent)).toBeGreaterThan(0.5);

      // Reopen restores directly in ch-3
      const reopened = await app.call(actor, {
        commandId: "library.read",
        idempotencyKey: "reopen-gbk",
        input: { resourceId },
      }, grant.handle);
      expect((reopened.value as { progress: { restoredFrom: string; restoredPartId: string } }).progress).toMatchObject({
        restoredFrom: "progress",
        restoredPartId: "ch-3",
      });

      // UTF-8 chaptered novel also imports identically
      const utf8Imp = await app.call(actor, {
        commandId: "library.importDocument",
        idempotencyKey: "imp-utf8",
        input: { title: "合成网文UTF8", format: "txt", bytes: [...new TextEncoder().encode(novelText)] },
      }, grant.handle);
      expect(utf8Imp.status).toBe("ok");
      expect(utf8Imp.value?.parts).toBe(3);
    } finally {
      app.close();
    }
  });

  it("preserves legacy single-part revisions, migrates unique anchors & body progress on repair, and flags ambiguous/missing anchors as needing repair", async () => {
    const { app, actor, grant } = await startApp();
    try {
      const fullNovel = [
        "第一章 启幕",
        "风起于青萍之末，重复的句子在此出现。",
        "",
        "第二章 伏笔",
        "独一无二的琥珀钥匙藏在钟楼里，重复的句子在此出现。",
        "",
        "第三章 尾声",
        "黎明照亮远方的山谷。",
      ].join("\n");

      // Seed a resource representing an existing legacy single-part ("body") TXT revision in SQLite.
      const file = path.join(tempProfile(), "legacy-novel.txt");
      fs.writeFileSync(file, fullNovel, "utf8");
      const libraryFile = inLibrary(app, file);
      const imported = await app.call(actor, {
        commandId: "library.importText",
        idempotencyKey: "legacy-seed",
        input: { title: "旧版单段小说", bytes: [...Buffer.from(fullNovel)] },
      }, grant.handle);
      expect(imported.status).toBe("ok");
      const resourceId = String(imported.value?.resourceId);
      const legacyRevId = String(imported.value?.revisionId);

      // Attach 3 notes to the legacy "body" revision: unique quote, ambiguous duplicate quote, and quote that will vanish
      const uniqueQuote = "独一无二的琥珀钥匙";
      const dupQuote = "重复的句子在此出现";
      const uniqueStart = [...fullNovel.slice(0, fullNovel.indexOf(uniqueQuote))].length;
      const dupStart = [...fullNovel.slice(0, fullNovel.indexOf(dupQuote))].length;

      const uniqueNote = await app.call(actor, {
        commandId: "notes.create",
        idempotencyKey: "note-unique",
        input: {
          title: "唯一引文笔记",
          text: "关于钥匙的线索",
          resourceId,
          resourceRevisionId: legacyRevId,
          locator: {
            kind: "text",
            partId: "body",
            representationId: legacyRevId,
            normalizationVersion: NORMALIZATION_V1,
            range: { start: uniqueStart, end: uniqueStart + [...uniqueQuote].length },
            quote: { exact: uniqueQuote },
          },
        },
      }, grant.handle);
      const dupNote = await app.call(actor, {
        commandId: "notes.create",
        idempotencyKey: "note-dup",
        input: {
          title: "歧义引文笔记",
          text: "两章都有的句子",
          resourceId,
          resourceRevisionId: legacyRevId,
          locator: {
            kind: "text",
            partId: "body",
            representationId: legacyRevId,
            normalizationVersion: NORMALIZATION_V1,
            range: { start: dupStart, end: dupStart + [...dupQuote].length },
            quote: { exact: dupQuote },
          },
        },
      }, grant.handle);

      // Save legacy single-part "body" reading progress (no quote, as saved by the novel reader) inside Chapter 2
      const progRes = await app.call(actor, {
        commandId: "progress.set",
        idempotencyKey: "legacy-prog",
        input: {
          contextId: null,
          resourceId,
          resourceRevisionId: legacyRevId,
          consumed: true,
          locator: {
            kind: "text",
            partId: "body",
            representationId: legacyRevId,
            normalizationVersion: NORMALIZATION_V1,
            range: { start: uniqueStart, end: uniqueStart + 8 },
          },
        },
      }, grant.handle);
      expect(progRes.status).toBe("ok");

      // Contract check: existing single-part revision is NEVER silently rewritten; reading & note open still work.
      const beforeRead = await app.call(actor, { commandId: "library.read", idempotencyKey: "legacy-read", input: { resourceId } }, grant.handle);
      expect((beforeRead.value as { parts: Array<{ id: string }> }).parts.map((p) => p.id)).toEqual(["body"]);
      const beforeOpen = await app.call(actor, { commandId: "notes.openSource", idempotencyKey: "legacy-open", input: { objectId: uniqueNote.value?.objectId } }, grant.handle);
      expect((beforeOpen.value as { status: string }).status).toBe("resolved");

      // Simulate orphaned legacy revision followed by repair into the new chapter-split parser (GB18030 file!)
      fs.writeFileSync(libraryFile, encodeGbk(fullNovel));
      app.store.sqlite.prepare("DELETE FROM resource_revisions WHERE id = ?").run(legacyRevId);
      const repaired = await app.call(actor, {
        commandId: "library.repairSource",
        idempotencyKey: "repair-chaptered",
        input: { resourceId, pathHandle: app.registerPath("file", libraryFile), encoding: "gb18030" },
      }, grant.handle);
      expect(repaired.status, repaired.error?.message).toBe("ok");
      const newRevId = String(repaired.value?.revisionId);
      expect(repaired.value?.parts).toBe(3);
      // 1 unique anchor + 1 progress row migrated; 1 ambiguous anchor kept unmapped for user repair
      expect(repaired.value?.relocated).toBe(2);
      expect(repaired.value?.pointersKept).toBe(1);

      // Unique note anchor migrated cleanly into Chapter 2 ("ch-2")
      const migratedUnique = await app.call(actor, {
        commandId: "notes.openSource",
        idempotencyKey: "open-unique-after",
        input: { objectId: uniqueNote.value?.objectId },
      }, grant.handle);
      expect(migratedUnique.value).toMatchObject({
        status: "resolved",
        partId: "ch-2",
        card: { status: "resolved", resourceRevisionId: newRevId, partId: "ch-2", partTitle: "第二章 伏笔", quote: uniqueQuote },
      });

      // Ambiguous note anchor stayed marked as needing repair (never guessed a chapter)
      const unmappedDup = await app.call(actor, {
        commandId: "notes.openSource",
        idempotencyKey: "open-dup-after",
        input: { objectId: dupNote.value?.objectId },
      }, grant.handle);
      expect((unmappedDup.value as { status: string; card: { status: string } }).status).toBe("missing_revision");
      expect((unmappedDup.value as { card: { status: string } }).card.status).toBe("missing_revision");

      // Legacy "body" reading progress migrated into Chapter 2 with accurate percent
      const readAfter = await app.call(actor, { commandId: "library.read", idempotencyKey: "read-after-repair", input: { resourceId } }, grant.handle);
      const afterDoc = readAfter.value as {
        parts: Array<{ id: string }>;
        progress: { restoredFrom: string; restoredPartId: string; restoredRange: { start: number } };
        readRanges: Array<{ partId?: string; start: number; end: number }>;
      };
      expect(afterDoc.parts.map((p) => p.id)).toEqual(["ch-1", "ch-2", "ch-3"]);
      expect(afterDoc.progress.restoredFrom).toBe("progress");
      expect(afterDoc.progress.restoredPartId).toBe("ch-2");
      expect(afterDoc.progress.restoredRange.start).toBeGreaterThan(0);
      expect(afterDoc.readRanges.some((r) => r.partId === "ch-2")).toBe(true);

      // Direct reader.resolveAnchor with legacy partId: "body" against chaptered revision:
      // 1) unique quote resolves to ch-2, 2) duplicate quote returns needs_review, 3) missing/quoteless returns unresolved (never parts[0])
      const directUnique = await app.call(actor, {
        commandId: "reader.resolveAnchor",
        idempotencyKey: "resolve-unique",
        input: {
          resourceRevisionId: newRevId,
          locator: { kind: "text", partId: "body", representationId: legacyRevId, normalizationVersion: NORMALIZATION_V1, range: { start: uniqueStart, end: uniqueStart + 9 }, quote: { exact: uniqueQuote } },
        },
      }, grant.handle);
      expect(directUnique.value).toMatchObject({ status: "resolved", partId: "ch-2", text: uniqueQuote });

      const directAmbiguous = await app.call(actor, {
        commandId: "reader.resolveAnchor",
        idempotencyKey: "resolve-dup",
        input: {
          resourceRevisionId: newRevId,
          locator: { kind: "text", partId: "body", representationId: legacyRevId, normalizationVersion: NORMALIZATION_V1, range: { start: dupStart, end: dupStart + 9 }, quote: { exact: dupQuote } },
        },
      }, grant.handle);
      expect(directAmbiguous.value).toMatchObject({ status: "needs_review" });

      const directMissing = await app.call(actor, {
        commandId: "reader.resolveAnchor",
        idempotencyKey: "resolve-missing",
        input: {
          resourceRevisionId: newRevId,
          locator: { kind: "text", partId: "body", representationId: legacyRevId, normalizationVersion: NORMALIZATION_V1, range: { start: 0, end: 4 } },
        },
      }, grant.handle);
      expect(directMissing.value).toMatchObject({ status: "unresolved", reason: "part missing" });
    } finally {
      app.close();
    }
  });
});

describe("large TXT (10 MiB) encoding & chapter-splitting budget (#125)", () => {
  it("parses a 10 MiB chaptered UTF-8 novel, a 10 MiB GB18030 novel, and a 10 MiB unchaptered TXT cleanly within budget", () => {
    const tailMark = "十兆末章校验标记";

    // 1) 10 MiB UTF-8 chaptered novel (200 chapters)
    const paraUtf8 = `${"这是用于测试十兆大文本自动分章与内存预算的合成段落内容。".repeat(20)}\n`;
    const chapterCount = 200;
    const repeatsPerChapter = Math.ceil((10 * 1024 * 1024) / (chapterCount * Buffer.byteLength(paraUtf8)));
    const chunks: string[] = [];
    for (let c = 1; c <= chapterCount; c += 1) {
      chunks.push(`第${c}章 合成章节${c}\n${paraUtf8.repeat(repeatsPerChapter)}`);
    }
    chunks.push(tailMark);
    const largeUtf8Bytes = new TextEncoder().encode(chunks.join("\n"));
    expect(largeUtf8Bytes.byteLength).toBeGreaterThanOrEqual(10 * 1024 * 1024);

    const t0 = performance.now();
    const parsedUtf8 = parseTextBytes(largeUtf8Bytes);
    const utf8Ms = performance.now() - t0;
    expect(utf8Ms).toBeLessThan(5000);
    expect(parsedUtf8.parts).toHaveLength(chapterCount);
    expect(parsedUtf8.toc).toHaveLength(chapterCount);
    expect(parsedUtf8.parts[chapterCount - 1]?.normalized).toContain(tailMark);

    // 2) 10 MiB GB18030 novel
    const gbkChapter = encodeGbk("第二章 终点\n这是末章的合成段落内容。\n");
    const gbkTail = encodeGbk(tailMark);
    const bodyUnit = encodeGbk("这是用于十兆GB18030大文本性能测试的合成段落。\n");
    const bodyCopies = Math.ceil((10 * 1024 * 1024) / bodyUnit.byteLength);
    const gbkParts: Uint8Array[] = [encodeGbk("第一章 起始\n")];
    for (let i = 0; i < bodyCopies; i += 1) gbkParts.push(bodyUnit);
    gbkParts.push(gbkChapter, gbkTail);
    const largeGbkBytes = new Uint8Array(Buffer.concat(gbkParts));
    expect(largeGbkBytes.byteLength).toBeGreaterThanOrEqual(10 * 1024 * 1024);

    const t1 = performance.now();
    const parsedGbk = parseTextBytes(largeGbkBytes);
    const gbkMs = performance.now() - t1;
    expect(gbkMs).toBeLessThan(5000);
    expect(parsedGbk.traits.encoding).toBe("gb18030");
    expect(parsedGbk.parts).toHaveLength(2);
    expect(parsedGbk.parts[1]?.normalized).toContain(tailMark);

    // 3) 10 MiB unchaptered single-line TXT fallback
    const plainBytes = Buffer.alloc(10 * 1024 * 1024, 0x41);
    const markerBuf = Buffer.from(tailMark);
    markerBuf.copy(plainBytes, plainBytes.length - markerBuf.length);
    const t2 = performance.now();
    const parsedPlain = parseTextBytes(new Uint8Array(plainBytes));
    const plainMs = performance.now() - t2;
    expect(plainMs).toBeLessThan(3000);
    expect(parsedPlain.parts).toHaveLength(1);
    expect(parsedPlain.parts[0]?.id).toBe("body");
    expect(parsedPlain.parts[0]?.normalized.endsWith(tailMark)).toBe(true);
  });
});
