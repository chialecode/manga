import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ICON_SIZES, generateAppIcons, inspectIco } from "./stage/installer-lib.mjs";
import { sanitizeTerminalJson, sanitizeTerminalText } from "./terminal-sanitize.mjs";

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const ICON_TARGETS = [
  {
    channel: "release",
    svg: "apps/desktop/assets/icon.svg",
    png: "apps/desktop/assets/icon.png",
    ico: "apps/desktop/assets/icon.ico",
  },
  {
    channel: "development",
    svg: "apps/desktop/assets/icon-dev.svg",
    png: "apps/desktop/assets/icon-dev.png",
    ico: "apps/desktop/assets/icon-dev.ico",
  },
];

async function decodeRawRgba(pngBuffer) {
  const { default: sharp } = await import("sharp");
  return sharp(pngBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

function extractIcoPngSlices(icoBuffer) {
  const count = icoBuffer.readUInt16LE(4);
  const slices = [];
  for (let i = 0; i < count; i += 1) {
    const base = 6 + i * 16;
    const widthByte = icoBuffer.readUInt8(base);
    const size = widthByte === 0 ? 256 : widthByte;
    const bytesInRes = icoBuffer.readUInt32LE(base + 8);
    const offset = icoBuffer.readUInt32LE(base + 12);
    slices.push({ size, png: icoBuffer.subarray(offset, offset + bytesInRes) });
  }
  return slices;
}

/**
 * Checks whether generated PNG (512x512) and multi-size ICO (16..256 px) match the committed
 * desktop brand assets. Performs exact byte comparison first; when running on a non-Windows
 * host whose libpng/zlib encoder emits different compressed bytes for identical pixels, falls
 * back to strict RGBA pixel comparison (max channel delta <= 1 for cross-platform librsvg rounding)
 * while still enforcing exact ICO container & size invariants.
 */
async function pngBuffersEquivalent(expectedPng, actualPng, { strictBytes }) {
  if (expectedPng.equals(actualPng)) return { ok: true, mode: "exact-bytes" };
  if (strictBytes) return { ok: false, mode: "bytes-differ" };
  try {
    const [a, b] = await Promise.all([decodeRawRgba(expectedPng), decodeRawRgba(actualPng)]);
    if (a.info.width !== b.info.width || a.info.height !== b.info.height || a.info.channels !== b.info.channels) {
      return { ok: false, mode: "dimensions-differ" };
    }
    let maxDelta = 0;
    for (let i = 0; i < a.data.length; i += 1) {
      const delta = Math.abs(a.data[i] - b.data[i]);
      if (delta > maxDelta) maxDelta = delta;
    }
    // Cross-platform librsvg antialiasing differences are at most 1/255 on curved corners;
    // any real SVG edit (color, stroke, badge, geometry) changes pixels dramatically.
    return maxDelta <= 1 ? { ok: true, mode: `rgba-delta-${maxDelta}` } : { ok: false, mode: `rgba-delta-${maxDelta}` };
  } catch {
    return { ok: false, mode: "decode-failed" };
  }
}

export async function checkAppIcons(root = defaultRoot, { strictBytes = process.platform === "win32" } = {}) {
  const errors = [];
  const checked = [];
  for (const target of ICON_TARGETS) {
    const svgPath = path.join(root, target.svg);
    const pngPath = path.join(root, target.png);
    const icoPath = path.join(root, target.ico);
    for (const [label, filePath] of [[target.svg, svgPath], [target.png, pngPath], [target.ico, icoPath]]) {
      if (!fs.existsSync(filePath)) errors.push(`${label}: missing icon asset`);
    }
    if (!fs.existsSync(svgPath) || !fs.existsSync(pngPath) || !fs.existsSync(icoPath)) continue;

    const generated = await generateAppIcons({ svgPath, pngPath: null, icoPath: null, sizes: ICON_SIZES });
    const diskPng = fs.readFileSync(pngPath);
    const diskIco = fs.readFileSync(icoPath);

    const pngMatch = await pngBuffersEquivalent(generated.png512, diskPng, { strictBytes });
    if (!pngMatch.ok) {
      errors.push(`${target.png}: out of sync with ${target.svg} (${pngMatch.mode}); run "node scripts/generate-icons.mjs"`);
    }

    const icoInfo = inspectIco(diskIco);
    if (!icoInfo.valid || JSON.stringify(icoInfo.sizes) !== JSON.stringify(ICON_SIZES)) {
      errors.push(`${target.ico}: invalid ICO structure or sizes (${icoInfo.problems.join(", ") || icoInfo.sizes.join(",")})`);
    } else if (!generated.ico.equals(diskIco)) {
      if (strictBytes) {
        errors.push(`${target.ico}: bytes out of sync with ${target.svg}; run "node scripts/generate-icons.mjs"`);
      } else {
        const genSlices = extractIcoPngSlices(generated.ico);
        const diskSlices = extractIcoPngSlices(diskIco);
        if (genSlices.length !== diskSlices.length) {
          errors.push(`${target.ico}: entry count mismatch (${diskSlices.length} vs ${genSlices.length})`);
        } else {
          for (let i = 0; i < genSlices.length; i += 1) {
            const sliceMatch = await pngBuffersEquivalent(genSlices[i].png, diskSlices[i].png, { strictBytes: false });
            if (!sliceMatch.ok) {
              errors.push(`${target.ico}: entry ${genSlices[i].size}px out of sync with ${target.svg} (${sliceMatch.mode}); run "node scripts/generate-icons.mjs"`);
              break;
            }
          }
        }
      }
    }

    checked.push({ channel: target.channel, pngMode: pngMatch.mode, icoSizes: icoInfo.sizes });
  }
  return { ok: errors.length === 0, errors, checked };
}

export async function regenerateAppIcons(root = defaultRoot) {
  const generated = [];
  for (const target of ICON_TARGETS) {
    const svgPath = path.join(root, target.svg);
    const pngPath = path.join(root, target.png);
    const icoPath = path.join(root, target.ico);
    const out = await generateAppIcons({ svgPath, pngPath, icoPath, sizes: ICON_SIZES });
    generated.push({ channel: target.channel, pngBytes: out.png512.length, icoBytes: out.ico.length, sizes: out.sizes });
  }
  return generated;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkMode = process.argv.includes("--check");
  if (checkMode) {
    const result = await checkAppIcons(defaultRoot);
    for (const error of result.errors) console.error(sanitizeTerminalText(`ERROR ${error}`));
    console.log(sanitizeTerminalJson({ status: result.ok ? "passed" : "failed", check: "generate-icons", checked: result.checked, errors: result.errors.length }));
    process.exitCode = result.ok ? 0 : 1;
  } else {
    const generated = await regenerateAppIcons(defaultRoot);
    console.log(sanitizeTerminalJson({ status: "generated", check: "generate-icons", generated }));
  }
}
