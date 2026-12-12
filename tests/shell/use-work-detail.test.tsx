/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useWorkDetail } from "../../apps/desktop/src/renderer/lib/use-work-detail.ts";

type Pending = { workId: string; resolve: (value: unknown) => void };

/** A host whose `works.get` answers only when the test says so; every other command answers at once with nothing. */
function installHost() {
  const pending: Pending[] = [];
  (window as unknown as { manga: unknown }).manga = {
    command(payload: { commandId: string; input?: { workId?: string } }) {
      if (payload.commandId !== "works.get") return Promise.resolve({ status: "ok", value: [] });
      return new Promise((resolve) => { pending.push({ workId: String(payload.input?.workId), resolve: (value) => resolve({ status: "ok", value }) }); });
    },
    onNotice: () => () => undefined,
  };
  const answer = async (workId: string) => {
    const index = pending.findIndex((item) => item.workId === workId);
    expect(index, `a works.get for ${workId} is waiting`).toBeGreaterThanOrEqual(0);
    const [item] = pending.splice(index, 1);
    await act(async () => { item!.resolve({ id: workId, title: `作品 ${workId}`, resources: [] }); });
  };
  return { pending, answer };
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { manga?: unknown }).manga;
});

describe("useWorkDetail keeps what it loaded with the work it was loaded for", () => {
  it("never renders one work with another's detail, not in the render that asks for the next one nor when the previous answer comes late", async () => {
    const host = installHost();
    const renders: Array<{ workId: string; shown: string | undefined }> = [];
    const { result, rerender } = renderHook(({ workId }) => {
      const state = useWorkDetail(workId, { metadata: false, voice: false });
      renders.push({ workId, shown: state.detail?.id });
      return state;
    }, { initialProps: { workId: "a" } });
    await host.answer("a");
    expect(result.current.detail?.id).toBe("a");

    // A reload of "a" is still on its way when "b" is asked for.
    act(() => { void result.current.reload(); });
    rerender({ workId: "b" });
    expect(result.current.detail).toBeNull();
    expect(result.current.status).toBe("loading");

    await host.answer("a");
    expect(result.current.detail).toBeNull();
    expect(result.current.status).toBe("loading");

    await host.answer("b");
    expect(result.current.detail?.id).toBe("b");
    expect(renders.filter((render) => render.shown !== undefined && render.shown !== render.workId)).toEqual([]);
  });

  it("ignores a reload from a render of the previous work, so the next work does not stay loading", async () => {
    const host = installHost();
    const { result, rerender } = renderHook(({ workId }) => useWorkDetail(workId, { metadata: false, voice: false }), { initialProps: { workId: "a" } });
    await host.answer("a");
    const staleReload = result.current.reload;

    rerender({ workId: "b" });
    let stale: unknown = "not answered";
    await act(async () => { void staleReload().then((value) => { stale = value; }); });
    expect(host.pending.filter((item) => item.workId === "a")).toHaveLength(0);
    expect(stale).toBeNull();

    await host.answer("b");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.detail?.id).toBe("b");
  });

  it("hands a reload from a render of the same work with other modules over to the current one, so the change it followed shows", async () => {
    const host = installHost();
    const { result, rerender } = renderHook(({ voice }) => useWorkDetail("a", { metadata: false, voice }), { initialProps: { voice: false } });
    await host.answer("a");
    const staleReload = result.current.reload;

    rerender({ voice: true });
    await host.answer("a");
    expect(result.current.status).toBe("ready");

    let stale: unknown = "not answered";
    await act(async () => { void staleReload().then((value) => { stale = value; }); });
    await host.answer("a");
    await waitFor(() => expect(stale).toMatchObject({ id: "a" }));
    expect(result.current.status).toBe("ready");
    expect(result.current.detail?.id).toBe("a");
  });
});
