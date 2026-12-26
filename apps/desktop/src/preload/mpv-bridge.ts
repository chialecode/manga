import { contextBridge, ipcRenderer, sharedTexture } from "electron";
import type { MpvBridge, MpvState } from "../mpv-ipc.ts";

// Draw and release inside preload so the native texture and its VideoFrame never cross contextBridge.
export function exposeMpv(): void {
  type Surface = {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D | null;
    contextLost: boolean;
    onFrame: (seconds: number | null) => void;
    dispose: () => void;
  };
  const surfaces = new Map<string, Surface>();
  const draw = (id: string, seconds: number | null, width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void) => {
    const surface = surfaces.get(id);
    if (!surface || surface.contextLost || !surface.canvas.isConnected) return;
    const { canvas, onFrame } = surface;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = surface.ctx ?? canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    surface.ctx = ctx;
    paint(ctx);
    onFrame(seconds);
  };

  sharedTexture?.setSharedTextureReceiver(async ({ importedSharedTexture }, id: string, seconds: number | null) => {
    try {
      const surface = surfaces.get(id);
      if (!surface || surface.contextLost || !surface.canvas.isConnected) return;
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
      const previous = surfaces.get(id);
      previous?.dispose();
      const onLost = (event: Event) => {
        event.preventDefault();
        surface.contextLost = true;
        surface.ctx = null;
      };
      const onRestored = () => {
        surface.contextLost = false;
        surface.ctx = canvas.getContext("2d", { alpha: false });
      };
      const surface: Surface = {
        canvas,
        ctx: canvas.getContext("2d", { alpha: false }),
        contextLost: false,
        onFrame,
        dispose: () => {
          canvas.removeEventListener("contextlost", onLost);
          canvas.removeEventListener("contextrestored", onRestored);
        },
      };
      canvas.addEventListener("contextlost", onLost);
      canvas.addEventListener("contextrestored", onRestored);
      surfaces.set(id, surface);
      return () => {
        if (surfaces.get(id) === surface) {
          surfaces.delete(id);
          surface.dispose();
        }
      };
    },
  };
  contextBridge.exposeInMainWorld("mangaMpv", bridge);
}
