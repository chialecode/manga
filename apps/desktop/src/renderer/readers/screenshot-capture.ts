/**
 * Taking a picture of what is on the page (NOTE-05). The picture is the source's own pixels: a video's current frame at the size the file is
 * decoded at, a comic page at its original size. Nothing is re-seeked or re-decoded by another program, so the picture is the frame the person sees.
 */

import { drawTextSubtitles, type TextSubtitleDraw } from "./subtitle-raster.ts";
import { danmakuCrop, type Box } from "./danmaku-model.ts";

export type Captured = { data: string; width: number; height: number };
export type CaptureFailure = "no-frame" | "tainted" | "encode";

/** A canvas result is a Blob; the command carries base64, which the reader of data URLs gives without holding the bytes twice in script. */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => { const text = String(reader.result); resolve(text.slice(text.indexOf(",") + 1)); };
    reader.onerror = () => reject(reader.error ?? new Error("the picture could not be read"));
    reader.readAsDataURL(blob);
  });
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/png"));
}

/** The canvas the flying comments are drawn on, the layer's size and where the picture is in it (CSS pixels), and how opaque they are. */
export type DanmakuDraw = { canvas: HTMLCanvasElement; layer: { width: number; height: number }; picture: Box; opacity: number };

/** The comments go where they are on screen over the picture; the ones in the bars around it are not in the picture and stay out (A-111). */
function drawDanmaku(context: CanvasRenderingContext2D, width: number, height: number, danmaku: DanmakuDraw): boolean {
  const crop = danmakuCrop(danmaku.canvas, danmaku.layer, danmaku.picture, { width, height });
  if (!crop) return false;
  context.save();
  context.globalAlpha = Math.min(1, Math.max(0, danmaku.opacity));
  context.drawImage(danmaku.canvas, crop.sx, crop.sy, crop.sw, crop.sh, crop.dx, crop.dy, crop.dw, crop.dh);
  context.restore();
  return true;
}

/** Encodes the native screenshot after optionally painting MANGA's danmaku on it. */
export async function captureVideoFrame(canvas: HTMLCanvasElement, { danmaku, text }: { danmaku?: DanmakuDraw | null; text?: TextSubtitleDraw | null }): Promise<(Captured & { danmakuDrawn: boolean; textDrawn: boolean }) | { failure: CaptureFailure }> {
  const { width, height } = canvas;
  if (width <= 0 || height <= 0) return { failure: "no-frame" };
  const context = canvas.getContext("2d");
  if (!context) return { failure: "encode" };
  try {
    const danmakuDrawn = danmaku ? drawDanmaku(context, width, height, danmaku) : false;
    const textDrawn = text ? drawTextSubtitles(context, width, height, text) > 0 : false;
    const blob = await toBlob(canvas);
    return blob ? { data: await blobToBase64(blob), width, height, danmakuDrawn, textDrawn } : { failure: "encode" };
  } catch {
    return { failure: "tainted" };
  }
}

/** A region of an image as fractions of the whole (the same coordinates a note's region source uses). */
export type Fractions = { x: number; y: number; width: number; height: number };

/** What a comic page is drawn as: a picture file's image, or a PDF page's canvas. */
export type PageDrawing = HTMLImageElement | HTMLCanvasElement | ImageBitmap;

function sizeOf(source: PageDrawing): { width: number; height: number } {
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) return { width: source.naturalWidth, height: source.naturalHeight };
  return { width: source.width, height: source.height };
}

/** A page's own pixels, or a part of them. A page that has not decoded yet has no size. */
export async function captureImage(image: PageDrawing, region?: Fractions): Promise<Captured | { failure: CaptureFailure }> {
  const natural = sizeOf(image);
  if (natural.width <= 0 || natural.height <= 0) return { failure: "no-frame" };
  const sx = region ? Math.max(0, Math.round(region.x * natural.width)) : 0;
  const sy = region ? Math.max(0, Math.round(region.y * natural.height)) : 0;
  const sw = region ? Math.min(natural.width - sx, Math.max(1, Math.round(region.width * natural.width))) : natural.width;
  const sh = region ? Math.min(natural.height - sy, Math.max(1, Math.round(region.height * natural.height))) : natural.height;
  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const context = canvas.getContext("2d");
  if (!context) return { failure: "encode" };
  try {
    context.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
    const blob = await toBlob(canvas);
    if (!blob) return { failure: "encode" };
    return { data: await blobToBase64(blob), width: sw, height: sh };
  } catch {
    return { failure: "tainted" };
  }
}

/** Pages side by side in the order they are seen, drawn at their own sizes on one canvas as tall as the tallest. */
export async function captureSpread(pages: PageDrawing[]): Promise<Captured | { failure: CaptureFailure }> {
  const sizes = pages.map(sizeOf);
  if (sizes.length === 0 || sizes.some((size) => size.width <= 0 || size.height <= 0)) return { failure: "no-frame" };
  const height = Math.max(...sizes.map((size) => size.height));
  const width = sizes.reduce((sum, size) => sum + size.width, 0);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return { failure: "encode" };
  try {
    let left = 0;
    pages.forEach((page, index) => {
      context.drawImage(page, left, Math.round((height - sizes[index]!.height) / 2));
      left += sizes[index]!.width;
    });
    const blob = await toBlob(canvas);
    if (!blob) return { failure: "encode" };
    return { data: await blobToBase64(blob), width, height };
  } catch {
    return { failure: "tainted" };
  }
}
