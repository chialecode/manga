import { contextBridge, ipcRenderer, sharedTexture } from "electron";
import type { MpvBridge, MpvState } from "../mpv-ipc.ts";

// Draw and release inside preload so the native texture and its VideoFrame never cross contextBridge.
export function exposeMpv(): void {
  const surfaces = new Map<string, { canvas: HTMLCanvasElement; onFrame: (seconds: number | null) => void }>();
  const draw = (id: string, seconds: number | null, width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void) => {
    const surface = surfaces.get(id);
    if (!surface) return;
    const { canvas, onFrame } = surface;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    paint(ctx);
    onFrame(seconds);
  };

  sharedTexture?.setSharedTextureReceiver(async ({ importedSharedTexture }, id: string, seconds: number | null) => {
    try {
      if (!surfaces.has(id)) return;
      const frame = importedSharedTexture.getVideoFrame();
      try {
        draw(id, seconds, frame.displayWidth, frame.displayHeight, (ctx) => ctx.drawImage(frame, 0, 0));
      } finally {
        frame.close();
      }
    } finally {
      importedSharedTexture.release();
    }
  });
  ipcRenderer.on("manga:mpv-frame", (_event, id: string, seconds: number | null, width: number, height: number, rgba: Uint8Array) => {
    try {
      const pixels = rgba.buffer instanceof ArrayBuffer && rgba.byteLength === width * height * 4
        ? new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength)
        : new Uint8ClampedArray(rgba);
      draw(id, seconds, width, height, (ctx) => ctx.putImageData(new ImageData(pixels, width, height), 0, 0));
    } finally {
      void ipcRenderer.invoke("manga:mpv-control", id, { kind: "frameReceived" }).catch(() => undefined);
    }
  });

  const bridge: MpvBridge = {
    open: (id, url, initial) => ipcRenderer.invoke("manga:mpv-open", id, url, initial),
    control: (id, command) => ipcRenderer.invoke("manga:mpv-control", id, command),
    onState(listener) {
      const handler = (_event: unknown, id: string, state: MpvState) => listener(id, state);
      ipcRenderer.on("manga:mpv-state", handler);
      return () => { ipcRenderer.removeListener("manga:mpv-state", handler); };
    },
    attach(id, selector, onFrame) {
      const canvas = document.getElementById(selector);
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error("Playback surface is unavailable");
      surfaces.set(id, { canvas, onFrame });
      return () => { surfaces.delete(id); };
    },
  };
  contextBridge.exposeInMainWorld("mangaMpv", bridge);
}
