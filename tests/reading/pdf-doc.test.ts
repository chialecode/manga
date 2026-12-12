/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { closePdfDocument, EXPECTED_VERSION, openPdfDocument, type PdfDocumentProxy } from "../../apps/desktop/src/renderer/readers/pdf-doc.ts";

type FakeTaskRecord = {
  url: string;
  deferred: PromiseWithResolvers<PdfDocumentProxy>;
  destroy: ReturnType<typeof vi.fn>;
};

const fake = vi.hoisted(() => ({
  tasks: [] as FakeTaskRecord[],
  version: "6.5.438",
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  get version() {
    return fake.version;
  },
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: (source: { url: string }) => {
    const deferred = Promise.withResolvers<PdfDocumentProxy>();
    const destroy = vi.fn(async () => undefined);
    const record: FakeTaskRecord = { url: source.url, deferred, destroy };
    fake.tasks.push(record);
    return { promise: deferred.promise, destroy };
  },
}));

const trackedUrls: string[] = [];
function openTracked(url: string) {
  trackedUrls.push(url);
  return openPdfDocument(url);
}

function makeDoc(id: string): PdfDocumentProxy {
  return {
    numPages: 1,
    getPage: vi.fn(async () => { throw new Error(`unexpected getPage(${id})`); }),
    destroy: vi.fn(async () => undefined),
  };
}

afterEach(() => {
  while (trackedUrls.length > 0) closePdfDocument(trackedUrls.pop()!);
  fake.tasks.length = 0;
  fake.version = EXPECTED_VERSION;
  vi.restoreAllMocks();
});

describe("openPdfDocument cache, cancellation, and LRU eviction", () => {
  it("shares one loading task across concurrent opens for the same URL", async () => {
    const url = "manga-media://pdf/concurrent";
    const first = openTracked(url);
    const second = openTracked(url);
    expect(second).toBe(first);

    await vi.waitFor(() => expect(fake.tasks).toHaveLength(1));
    const doc = makeDoc("concurrent");
    fake.tasks[0]!.deferred.resolve(doc);

    expect(await first).toBe(doc);
    expect(await second).toBe(doc);
    expect(fake.tasks[0]!.destroy).not.toHaveBeenCalled();
  });

  it("rejects an in-flight open closed before loading, destroys the task once, and never evicts a newer retry", async () => {
    const url = "manga-media://pdf/reopen";
    const first = openTracked(url);
    await vi.waitFor(() => expect(fake.tasks).toHaveLength(1));
    const firstTask = fake.tasks[0]!;

    closePdfDocument(url);
    expect(firstTask.destroy).toHaveBeenCalledTimes(1);

    const retry = openTracked(url);
    expect(retry).not.toBe(first);
    await vi.waitFor(() => expect(fake.tasks).toHaveLength(2));

    // Late rejection from the cancelled first task must not disturb the newer cached retry.
    firstTask.deferred.reject(new Error("aborted"));
    await expect(first).rejects.toThrow("aborted");
    expect(firstTask.destroy).toHaveBeenCalledTimes(1);

    const doc = makeDoc("retry");
    fake.tasks[1]!.deferred.resolve(doc);
    expect(await retry).toBe(doc);
    expect(openTracked(url)).toBe(retry);
  });

  it("drops a failed open from cache so the next open retries cleanly", async () => {
    const url = "manga-media://pdf/fail-then-ok";
    const failed = openTracked(url);
    await vi.waitFor(() => expect(fake.tasks).toHaveLength(1));
    fake.tasks[0]!.deferred.reject(new Error("network timeout"));
    await expect(failed).rejects.toThrow("network timeout");
    expect(fake.tasks[0]!.destroy).toHaveBeenCalledTimes(1);

    const retried = openTracked(url);
    expect(retried).not.toBe(failed);
    await vi.waitFor(() => expect(fake.tasks).toHaveLength(2));
    const doc = makeDoc("recovered");
    fake.tasks[1]!.deferred.resolve(doc);
    expect(await retried).toBe(doc);
  });

  it("evicts and closes the least-recently-used document when exceeding MAX_OPEN", async () => {
    const a = "manga-media://pdf/lru-a";
    const b = "manga-media://pdf/lru-b";
    const c = "manga-media://pdf/lru-c";

    const pa = openTracked(a);
    const pb = openTracked(b);
    await vi.waitFor(() => expect(fake.tasks).toHaveLength(2));
    fake.tasks[0]!.deferred.resolve(makeDoc("a"));
    fake.tasks[1]!.deferred.resolve(makeDoc("b"));
    await Promise.all([pa, pb]);

    // Touch `a` so `b` becomes the least-recently-used entry.
    expect(openTracked(a)).toBe(pa);

    const pc = openTracked(c);
    await vi.waitFor(() => expect(fake.tasks).toHaveLength(3));
    expect(fake.tasks[1]!.destroy).toHaveBeenCalledTimes(1);
    expect(fake.tasks[0]!.destroy).not.toHaveBeenCalled();

    fake.tasks[2]!.deferred.resolve(makeDoc("c"));
    await pc;
  });

  it("destroys a late-resolving task if closed before the dynamic import settles", async () => {
    const url = "manga-media://pdf/close-early";
    const pending = openTracked(url);
    // Close synchronously before the dynamic import microtask runs.
    closePdfDocument(url);
    await expect(pending).rejects.toThrow("pdf document closed before opening");
    expect(fake.tasks).toHaveLength(0);
  });
});
