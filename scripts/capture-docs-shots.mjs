#!/usr/bin/env node
/**
 * Deterministic live Electron screenshot capture for README documentation assets (`docs/assets/*.png`).
 *
 * - Builds `apps/desktop/.vite/` via Vite when bundles are absent (or `--rebuild` is passed).
 * - Boots the real Electron desktop app against a 100% synthetic temporary profile in `os.tmpdir()`
 *   with `MANGA_QUIET=1` (muted audio, zero focus steal) and `MANGA_OFFLINE_LOCK=1`
 *   (transport-layer 0-byte offline privacy lock; zero external network requests).
 * - Captures 6 crisp `1440x900` PNGs directly into `docs/assets/`:
 *   1. `hero-workspace-light.png` — Main reading workspace + Contextual Right Dock (light)
 *   2. `hero-workspace-dark.png`  — Main reading workspace + Contextual Right Dock (dark)
 *   3. `library-shelf.png`        — Unified local library shelf with vector-rendered covers
 *   4. `agent-chat-audit.png`     — Auditable AI conversation with reasoning trace, tool steps & pending proposal
 *   5. `creative-whiteboard.png`  — Creative whiteboard canvas + project right dock
 *   6. `downloads-manager.png`    — Built-in BitTorrent downloads manager (queue, progress, work link)
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import Database from "better-sqlite3";
import { _electron as electron } from "playwright-core";
import sharp from "sharp";
import { build as viteBuild } from "vite";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const desktopDir = path.join(repoRoot, "apps", "desktop");
const assetsDir = path.join(repoRoot, "docs", "assets");

const VIEWPORT = { width: 1440, height: 900 };
const REBUILD = process.argv.includes("--rebuild");

const COVER_SPECS = [
  {
    key: "novel-star",
    title: "星穹编年史：钟楼的琥珀",
    titleLines: ["星穹编年史", "钟楼的琥珀"],
    subtitle: "VOLUME I · CLOCKTOWER",
    author: "苍穹文库 · 轻小说",
    bg1: "#171C3A",
    bg2: "#2C3566",
    accent: "#F3B664",
    accent2: "#DE6C9B",
    badge: "LIGHT NOVEL",
    motif: "clocktower",
  },
  {
    key: "novel-harbor",
    title: "雾港观测日志",
    titleLines: ["雾港观测日志"],
    subtitle: "HARBOR LOGBOOK",
    author: "潮汐丛书 · 悬疑",
    bg1: "#163038",
    bg2: "#2B5B66",
    accent: "#F4D58D",
    accent2: "#8ECAE6",
    badge: "NOVEL",
    motif: "lighthouse",
  },
  {
    key: "novel-train",
    title: "暮色列车与第七站台",
    titleLines: ["暮色列车与", "第七站台"],
    subtitle: "PLATFORM SEVEN",
    author: "黄昏社 · 奇幻",
    bg1: "#3D1E38",
    bg2: "#7A3B54",
    accent: "#FFB88C",
    accent2: "#F6D5F7",
    badge: "NOVEL",
    motif: "train",
  },
  {
    key: "novel-library",
    title: "白夜图书馆手札",
    titleLines: ["白夜图书馆", "手札"],
    subtitle: "WHITE NIGHT ARCHIVE",
    author: "星砂文库 · 文学",
    bg1: "#1F2A44",
    bg2: "#4A5878",
    accent: "#E8D5B7",
    accent2: "#9FB7D9",
    badge: "NOVEL",
    motif: "archive",
  },
  {
    key: "comic-cruiser",
    title: "白昼巡航者 Vol.01",
    titleLines: ["白昼巡航者", "Vol.01"],
    subtitle: "DAYLIGHT CRUISER",
    author: "云海连载 · 冒险",
    bg1: "#144272",
    bg2: "#2C74B3",
    accent: "#FFF3B0",
    accent2: "#8ECAE6",
    badge: "COMIC · VOL.01",
    motif: "airship",
  },
  {
    key: "comic-ginkgo",
    title: "银杏街旧书店事件簿",
    titleLines: ["银杏街旧书店", "事件簿"],
    subtitle: "GINKGO BOOKSHOP",
    author: "秋枫漫画 · 日常推理",
    bg1: "#4A2E14",
    bg2: "#8B5A2B",
    accent: "#F7C948",
    accent2: "#FFE8A3",
    badge: "COMIC · VOL.02",
    motif: "ginkgo",
  },
  {
    key: "comic-glass",
    title: "玻璃花房的机械师",
    titleLines: ["玻璃花房的", "机械师"],
    subtitle: "BOTANICAL CLOCKWORK",
    author: "森屿工坊 · 蒸汽朋克",
    bg1: "#183A37",
    bg2: "#2E6F5E",
    accent: "#C8E6A0",
    accent2: "#E9C46A",
    badge: "COMIC · VOL.01",
    motif: "greenhouse",
  },
  {
    key: "comic-tower",
    title: "雨季信号塔 04",
    titleLines: ["雨季信号塔", "04"],
    subtitle: "MONSOON RELAY",
    author: "青空月刊 · 科幻",
    bg1: "#1E2235",
    bg2: "#3F4B7A",
    accent: "#8CE0FF",
    accent2: "#F2A1C7",
    badge: "COMIC · VOL.04",
    motif: "tower",
  },
];

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function shortHash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

function motifSvg(spec) {
  switch (spec.motif) {
    case "clocktower":
      return `
        <circle cx="330" cy="175" r="78" fill="${spec.accent}" opacity="0.20"/>
        <circle cx="330" cy="175" r="54" fill="none" stroke="${spec.accent}" stroke-width="3" opacity="0.88"/>
        <line x1="330" y1="175" x2="330" y2="136" stroke="${spec.accent}" stroke-width="4" stroke-linecap="round"/>
        <line x1="330" y1="175" x2="360" y2="188" stroke="${spec.accent}" stroke-width="3" stroke-linecap="round"/>
        <path d="M185 450 L185 265 L240 205 L295 265 L295 450 Z" fill="#0E1228" opacity="0.62"/>
        <rect x="218" y="285" width="44" height="62" rx="22" fill="${spec.accent}" opacity="0.72"/>
        <circle cx="110" cy="130" r="3" fill="#FFF"/>
        <circle cx="152" cy="96" r="2" fill="#FFF" opacity="0.8"/>
        <circle cx="408" cy="112" r="2.5" fill="#FFF" opacity="0.85"/>
        <circle cx="92" cy="212" r="2" fill="${spec.accent2}" opacity="0.9"/>
      `;
    case "lighthouse":
      return `
        <polygon points="240,175 470,105 470,245" fill="${spec.accent}" opacity="0.22"/>
        <circle cx="240" cy="175" r="24" fill="${spec.accent}" opacity="0.85"/>
        <path d="M214 445 L226 196 L254 196 L266 445 Z" fill="#0E2026" opacity="0.72"/>
        <path d="M0 400 Q120 374 240 400 T480 398 L480 460 L0 460 Z" fill="${spec.accent2}" opacity="0.22"/>
        <path d="M0 426 Q140 406 280 428 T480 420 L480 460 L0 460 Z" fill="#0B191F" opacity="0.52"/>
      `;
    case "train":
      return `
        <circle cx="240" cy="215" r="92" fill="${spec.accent}" opacity="0.28"/>
        <circle cx="240" cy="215" r="56" fill="${spec.accent}" opacity="0.65"/>
        <rect x="44" y="290" width="392" height="58" rx="10" fill="#231020" opacity="0.76"/>
        <rect x="74" y="304" width="44" height="24" rx="4" fill="${spec.accent}" opacity="0.88"/>
        <rect x="134" y="304" width="44" height="24" rx="4" fill="${spec.accent}" opacity="0.88"/>
        <rect x="194" y="304" width="44" height="24" rx="4" fill="${spec.accent}" opacity="0.88"/>
        <rect x="254" y="304" width="44" height="24" rx="4" fill="${spec.accent}" opacity="0.88"/>
        <rect x="314" y="304" width="44" height="24" rx="4" fill="${spec.accent}" opacity="0.88"/>
        <line x1="20" y1="362" x2="460" y2="362" stroke="${spec.accent2}" stroke-width="2" opacity="0.5"/>
      `;
    case "archive":
      return `
        <circle cx="240" cy="182" r="74" fill="${spec.accent}" opacity="0.18"/>
        <rect x="116" y="150" width="248" height="218" rx="14" fill="none" stroke="${spec.accent}" stroke-width="2.5" opacity="0.6"/>
        <line x1="240" y1="150" x2="240" y2="368" stroke="${spec.accent}" stroke-width="2" opacity="0.5"/>
        <line x1="146" y1="205" x2="218" y2="205" stroke="${spec.accent2}" stroke-width="3" opacity="0.7"/>
        <line x1="146" y1="232" x2="210" y2="232" stroke="${spec.accent2}" stroke-width="3" opacity="0.5"/>
        <line x1="262" y1="205" x2="334" y2="205" stroke="${spec.accent}" stroke-width="3" opacity="0.7"/>
        <line x1="262" y1="232" x2="320" y2="232" stroke="${spec.accent}" stroke-width="3" opacity="0.5"/>
      `;
    case "airship":
      return `
        <ellipse cx="250" cy="196" rx="138" ry="52" fill="#FFFFFF" opacity="0.92"/>
        <ellipse cx="250" cy="196" rx="138" ry="20" fill="${spec.accent2}" opacity="0.45"/>
        <rect x="206" y="254" width="88" height="22" rx="8" fill="#0E2A47"/>
        <line x1="224" y1="246" x2="224" y2="256" stroke="#0E2A47" stroke-width="3"/>
        <line x1="276" y1="246" x2="276" y2="256" stroke="#0E2A47" stroke-width="3"/>
        <circle cx="105" cy="318" r="48" fill="#FFFFFF" opacity="0.22"/>
        <circle cx="170" cy="336" r="58" fill="#FFFFFF" opacity="0.24"/>
        <circle cx="355" cy="322" r="64" fill="#FFFFFF" opacity="0.20"/>
      `;
    case "ginkgo":
      return `
        <circle cx="352" cy="150" r="88" fill="${spec.accent}" opacity="0.22"/>
        <path d="M240 310 C180 250 165 180 240 165 C315 180 300 250 240 310 Z" fill="${spec.accent}" opacity="0.88"/>
        <line x1="240" y1="310" x2="240" y2="386" stroke="${spec.accent2}" stroke-width="5" stroke-linecap="round"/>
        <rect x="82" y="340" width="316" height="92" rx="12" fill="#2A190A" opacity="0.62"/>
        <line x1="110" y1="370" x2="370" y2="370" stroke="${spec.accent2}" stroke-width="2" opacity="0.4"/>
      `;
    case "greenhouse":
      return `
        <path d="M100 410 L100 230 A140 140 0 0 1 380 230 L380 410 Z" fill="none" stroke="${spec.accent}" stroke-width="3" opacity="0.72"/>
        <path d="M145 410 L145 242 A95 95 0 0 1 335 242 L335 410 Z" fill="${spec.accent}" opacity="0.16"/>
        <circle cx="240" cy="240" r="46" fill="none" stroke="${spec.accent2}" stroke-width="4" stroke-dasharray="10 6"/>
        <circle cx="240" cy="240" r="18" fill="${spec.accent2}" opacity="0.85"/>
      `;
    default:
      return `
        <circle cx="240" cy="166" r="62" fill="none" stroke="${spec.accent}" stroke-width="2.5" opacity="0.45"/>
        <circle cx="240" cy="166" r="102" fill="none" stroke="${spec.accent2}" stroke-width="2" opacity="0.28"/>
        <polygon points="240,126 196,420 284,420" fill="#101526" opacity="0.76"/>
        <circle cx="240" cy="166" r="14" fill="${spec.accent}" opacity="0.92"/>
        <line x1="88" y1="120" x2="72" y2="260" stroke="#FFFFFF" stroke-width="1.5" opacity="0.22"/>
        <line x1="392" y1="140" x2="376" y2="280" stroke="#FFFFFF" stroke-width="1.5" opacity="0.22"/>
      `;
  }
}

async function renderCoverPng(spec) {
  const titleLines = spec.titleLines;
  const startY = titleLines.length > 1 ? 498 : 532;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="640" viewBox="0 0 480 640">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0.8" y2="1">
        <stop offset="0%" stop-color="${spec.bg1}"/>
        <stop offset="100%" stop-color="${spec.bg2}"/>
      </linearGradient>
      <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#000000" stop-opacity="0"/>
        <stop offset="56%" stop-color="#000000" stop-opacity="0.14"/>
        <stop offset="100%" stop-color="#070A12" stop-opacity="0.88"/>
      </linearGradient>
    </defs>
    <rect width="480" height="640" fill="url(#bg)"/>
    <rect x="0" y="0" width="16" height="640" fill="#000000" opacity="0.22"/>
    <rect x="24" y="24" width="432" height="592" rx="14" fill="none" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="1.5"/>
    ${motifSvg(spec)}
    <rect width="480" height="640" fill="url(#fade)"/>
    <rect x="40" y="42" width="152" height="28" rx="14" fill="#FFFFFF" fill-opacity="0.16"/>
    <text x="116" y="61" text-anchor="middle" font-family="Segoe UI, Microsoft YaHei UI, sans-serif" font-size="12" font-weight="700" letter-spacing="1.4" fill="#FFFFFF">${escapeXml(spec.badge)}</text>
    <text x="42" y="${startY - 38}" font-family="Segoe UI, Microsoft YaHei UI, sans-serif" font-size="13" font-weight="600" letter-spacing="2.2" fill="${spec.accent}">${escapeXml(spec.subtitle)}</text>
    ${titleLines.map((line, i) => `<text x="42" y="${startY + i * 44}" font-family="Microsoft YaHei UI, Segoe UI, sans-serif" font-size="34" font-weight="700" fill="#FFFFFF">${escapeXml(line)}</text>`).join("")}
    <text x="42" y="594" font-family="Microsoft YaHei UI, Segoe UI, sans-serif" font-size="15" fill="#FFFFFF" fill-opacity="0.72">${escapeXml(spec.author)}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function renderComicPagePng(pageNumber, seriesTitle) {
  const palette = pageNumber % 2 === 0 ? ["#F7F8FC", "#1C2438", "#3B82F6"] : ["#FAF9F5", "#1F232E", "#AD3268"];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1280" viewBox="0 0 900 1280">
    <rect width="900" height="1280" fill="${palette[0]}"/>
    <rect x="44" y="48" width="812" height="340" rx="8" fill="#FFFFFF" stroke="${palette[1]}" stroke-width="5"/>
    <circle cx="670" cy="180" r="90" fill="${palette[2]}" opacity="0.16"/>
    <rect x="44" y="416" width="390" height="390" rx="8" fill="#FFFFFF" stroke="${palette[1]}" stroke-width="5"/>
    <rect x="466" y="416" width="390" height="390" rx="8" fill="#FFFFFF" stroke="${palette[1]}" stroke-width="5"/>
    <rect x="44" y="834" width="812" height="360" rx="8" fill="#FFFFFF" stroke="${palette[1]}" stroke-width="5"/>
    <text x="86" y="130" font-family="Microsoft YaHei UI, sans-serif" font-size="30" font-weight="700" fill="${palette[1]}">${escapeXml(seriesTitle)} · 第 ${pageNumber} 页</text>
    <text x="86" y="185" font-family="Microsoft YaHei UI, sans-serif" font-size="22" fill="#525B70">「云层之上的观测塔，在正午准时亮起了航标灯。」</text>
    <text x="86" y="1238" font-family="Segoe UI, sans-serif" font-size="18" fill="#687184">SYNTHETIC COMIC FIXTURE · PAGE 0${pageNumber}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function buildStoredZip(entries) {
  const heads = [];
  const central = [];
  let offset = 0;
  for (const [name, body] of entries) {
    const file = Buffer.from(name, "utf8");
    const crc = zlib.crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(file.length, 26);
    heads.push(local, file, body);
    const row = Buffer.alloc(46);
    row.writeUInt32LE(0x02014b50, 0);
    row.writeUInt16LE(20, 4);
    row.writeUInt16LE(20, 6);
    row.writeUInt32LE(crc, 16);
    row.writeUInt32LE(body.length, 20);
    row.writeUInt32LE(body.length, 24);
    row.writeUInt16LE(file.length, 28);
    row.writeUInt32LE(offset, 42);
    central.push(row, file);
    offset += local.length + file.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...heads, directory, end]);
}

function buildStarChronicleNovelText() {
  return [
    "第一章 旧钟楼的零点三刻",
    "",
    "深秋的细雨落在新港城北区的石板路上，旧天文钟楼的铜钟却在零点三刻突然停摆。值夜的修表匠抬头望向塔顶，只见原本呈青灰色的表盘边缘泛起一层极淡的琥珀微光，像封存了数十年的松脂被重新点亮。",
    "",
    "林澈推开观测馆侧门时，怀表指针刚好慢了四分钟。他将潮湿的伞靠在玄关木架旁，顺手翻开馆长留在案头的蓝色观测手记——扉页上只有一行用钢笔反复描粗的小字：「琥珀色的钥匙不在藏书库，它一直藏在旧钟楼的北侧齿轮夹层里。」",
    "",
    "窗外传来码头汽笛的低鸣，雨幕把远处的街灯晕成一片柔和的暖黄。馆内壁炉早已熄灭，可书架最上层的星图卷轴却微微发烫，仿佛刚刚被人展开过。林澈举起提灯，沿着螺旋木梯向上走去，木阶在脚步下发出细碎而清晰的回响。",
    "",
    "在三楼转角的玻璃展柜前，他停住了脚步。原本陈列黄铜六分仪的绒布垫上空无一物，只留下一枚压着半张车票的蜡封信笺。车票的日期印着七年前的十月十七日，目的地是已经废止的第七站台。",
    "",
    "「如果钟摆停在零点三刻，」林澈轻声念出信笺背面的批注，「就不要相信任何校准过的标准时。」",
    "",
    "第二章 观测手记与消失的七分钟",
    "",
    "次日清晨，雾气尚未散尽，档案馆的阅览室里已经坐了两位不速之客。自称来自海事测绘局的沈砚把一只装满胶片的铁盒推过桌面，盒子边缘印着与旧钟楼表盘如出一辙的星轨徽记。",
    "",
    "「昨晚整座北区的机械钟都在同一瞬间停了七分钟，」沈砚指了指投影幕布上的潮汐曲线，「唯独观测馆地窖里的水银气压计没有中断记录。老馆长失踪前最后一个联系的人，就是你。」",
    "",
    "林澈没有立刻回答，而是从外套内袋取出那枚琥珀色的钥匙，轻轻放在台灯的光晕之下。细看之下，钥匙齿纹间竟刻着一串微缩经纬度，与第七站台旧铁路图的终点分毫不差。",
    "",
    "第三章 第七站台的回声",
    "",
    "傍晚六时，城郊废弃的铁道尽头亮起一盏孤灯。铁轨缝隙里长满耐寒的苔藓，唯有站台候车亭的长椅一尘不染。林澈把观测手记平摊在膝头，逐行对照着钟楼停摆时刻与七年前的列车时刻表。",
    "",
    "原来那消失的七分钟，并非机械故障，而是旧馆长特意留下的时间窗口——只有当北塔铜钟与码头雾号形成共振，通往地下星象库的气压闸门才会解除锁定。",
    "",
    "第四章 星穹之下",
    "",
    "当最后一道铜门缓缓滑开，整座地下穹顶映入眼帘。数百面抛光黄铜星盘在柔和的冷光下无声旋转，将七年来每一次未曾公开的观测记录悉数封存。林澈翻开手记的末页，终于看懂了那句留给后来者的寄语：真正的记录，从不畏惧时间流逝。",
  ].join("\n");
}

function buildShortNovelText(title, premise) {
  return [
    `第一章 ${title}序幕`,
    "",
    premise,
    "",
    "海风掠过防波堤上的铁栏杆，将手写记录本翻到最新的一页。远处的信号灯规律闪烁，提醒着每一位守望者保持耐心与清醒。",
    "",
    "第二章 静默的证言",
    "",
    "沿着旧地图上的铅笔批注一路向北，所有零散的线索终于在黎明前夕串联成完整的轨迹。",
  ].join("\n");
}

async function ensureDesktopViteBuild() {
  const outputs = [
    path.join(desktopDir, ".vite", "build", "main.cjs"),
    path.join(desktopDir, ".vite", "build", "full-main.cjs"),
    path.join(desktopDir, ".vite", "build", "preload.cjs"),
    path.join(desktopDir, ".vite", "renderer", "main_window", "index.html"),
  ];
  if (!REBUILD && outputs.every((file) => fs.existsSync(file))) {
    console.log("[shots] Reusing existing apps/desktop/.vite build (pass --rebuild to force)");
    return;
  }
  console.log("[shots] Building apps/desktop Vite bundles (bootstrap, main, preload, renderer)...");
  const prevCwd = process.cwd();
  process.chdir(desktopDir);
  const nodeResolve = {
    browserField: false,
    conditions: ["node"],
    mainFields: ["module", "jsnext:main", "jsnext"],
  };
  try {
    await viteBuild({ configFile: path.join(desktopDir, "vite.bootstrap.config.ts"), resolve: nodeResolve, logLevel: "warn" });
    await viteBuild({
      configFile: path.join(desktopDir, "vite.main.config.ts"),
      resolve: nodeResolve,
      logLevel: "warn",
      define: {
        MAIN_WINDOW_VITE_DEV_SERVER_URL: "undefined",
        MAIN_WINDOW_VITE_NAME: JSON.stringify("main_window"),
      },
    });
    await viteBuild({
      configFile: false,
      logLevel: "warn",
      build: {
        emptyOutDir: false,
        outDir: ".vite/build",
        sourcemap: true,
        lib: {
          entry: "src/preload/preload.ts",
          formats: ["cjs"],
          fileName: () => "preload.cjs",
        },
        rollupOptions: {
          external: ["electron"],
          output: { inlineDynamicImports: true },
        },
      },
    });
    await viteBuild({ configFile: path.join(desktopDir, "vite.renderer.config.ts"), base: "./", logLevel: "warn" });
  } finally {
    process.chdir(prevCwd);
  }
}

function electronBinaryPath() {
  const exe = process.platform === "win32" ? "electron.exe" : "electron";
  const candidate = path.join(repoRoot, "node_modules", "electron", "dist", exe);
  if (!fs.existsSync(candidate)) {
    throw new Error(`Electron binary not found at ${candidate}. Run pnpm install first.`);
  }
  return candidate;
}

async function launchElectronSession(envOverrides, { needPaint = false } = {}) {
  const electronApp = await electron.launch({
    executablePath: electronBinaryPath(),
    args: [
      desktopDir,
      "--force-device-scale-factor=1",
      "--disable-features=CalculateNativeWinOcclusion",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      "--mute-audio",
    ],
    cwd: repoRoot,
    env: {
      ...process.env,
      MANGA_QUIET: "1",
      MANGA_OFFLINE_LOCK: "1",
      MANGA_BUILD_VERSION: "0.1.0",
      ...envOverrides,
    },
  });
  const proc = electronApp.process();

  try {
    const page = await electronApp.firstWindow({ timeout: 25_000 });
    await page.waitForFunction(() => typeof window.manga?.command === "function", { timeout: 20_000 });
    await page.waitForSelector('[data-testid="nav-home"]', { state: "attached", timeout: 25_000 });

    if (needPaint) {
      // Position off-screen and call showInactive() so Windows Viz compositor paints frames
      // cleanly with zero focus steal, zero taskbar entry, and zero desktop flash.
      await electronApp.evaluate(({ BrowserWindow }, { w, h }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) throw new Error("No BrowserWindow available");
        win.setSkipTaskbar(true);
        win.setBounds({ x: -3200, y: 0, width: w, height: h });
        win.setContentSize(w, h);
        win.showInactive();
        win.blur();
        win.webContents.invalidate();
      }, { w: VIEWPORT.width, h: VIEWPORT.height });
      await page.evaluate(() => window.dispatchEvent(new Event("resize")));
      await page.waitForTimeout(400);
    }

    async function command(commandId, input = {}) {
      const res = await page.evaluate(
        async ({ commandId: cid, input: inp }) => {
          const key = `shots-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          return await window.manga.command({ commandId: cid, idempotencyKey: key, input: inp });
        },
        { commandId, input },
      );
      if (!res || res.status !== "ok") {
        throw new Error(`IPC ${commandId} failed: ${JSON.stringify(res?.error ?? res)}`);
      }
      return res.value;
    }

    async function captureWindowPng(targetPath) {
      const base64 = await electronApp.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) throw new Error("No BrowserWindow available");
        win.webContents.invalidate();
        const image = await win.webContents.capturePage(undefined, { stayAwake: true });
        return image.toPNG().toString("base64");
      });
      fs.writeFileSync(targetPath, Buffer.from(base64, "base64"));
    }

    async function close() {
      try {
        await electronApp.evaluate(({ app }) => app.quit()).catch(() => {});
        await electronApp.close().catch(() => {});
      } catch {
        // ignore disconnect on quit
      }
      if (proc && proc.exitCode === null) {
        await new Promise((r) => setTimeout(r, 800));
        if (proc.exitCode === null) {
          proc.kill("SIGKILL");
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    }

    return { electronApp, page, command, captureWindowPng, close };
  } catch (err) {
    await electronApp.close().catch(() => {});
    if (proc && proc.exitCode === null) {
      proc.kill("SIGKILL");
      await new Promise((r) => setTimeout(r, 400));
    }
    throw err;
  }
}

async function seedSyntheticProfile(tempRoot, envOverrides) {
  console.log("[shots] Pass 1: seeding 100% synthetic library, project, whiteboard & conversation via live IPC...");
  const covers = new Map();
  for (const spec of COVER_SPECS) {
    covers.set(spec.key, await renderCoverPng(spec));
  }
  const cruiserPages = [];
  for (let i = 1; i <= 6; i += 1) {
    cruiserPages.push([`00${i}.png`, await renderComicPagePng(i, "白昼巡航者 Vol.01")]);
  }
  const makeComicZip = async (title) => buildStoredZip([
    ["001.png", await renderComicPagePng(1, title)],
    ["002.png", await renderComicPagePng(2, title)],
  ]);

  const session = await launchElectronSession(envOverrides);
  const ids = {};
  try {
    await session.command("settings.skipAi", {});

    const novelStar = await session.command("library.importDocument", {
      title: "星穹编年史：第一卷 钟楼的琥珀",
      format: "txt",
      bytes: [...Buffer.from(buildStarChronicleNovelText(), "utf8")],
    });
    const novelHarbor = await session.command("library.importDocument", {
      title: "雾港观测日志",
      format: "txt",
      bytes: [...Buffer.from(buildShortNovelText("雾港观测日志", "大雾笼罩潮汐灯塔的第七夜，无线电台收到了来自无人观测站的整点报时。"), "utf8")],
    });
    const novelTrain = await session.command("library.importDocument", {
      title: "暮色列车与第七站台",
      format: "txt",
      bytes: [...Buffer.from(buildShortNovelText("暮色列车与第七站台", "每逢秋分黄昏，废弃多年的城郊第七站台总会准时停靠一列无名蓝皮列车。"), "utf8")],
    });
    const novelLibrary = await session.command("library.importDocument", {
      title: "白夜图书馆手札",
      format: "txt",
      bytes: [...Buffer.from(buildShortNovelText("白夜图书馆手札", "北境夏至永昼时分，穹顶阅览室的玻璃穹窿会折射出百年前手稿的隐形墨迹。"), "utf8")],
    });
    const comicCruiser = await session.command("library.importDocument", {
      title: "白昼巡航者 Vol.01",
      kind: "comic",
      format: "cbz",
      bytes: [...buildStoredZip(cruiserPages)],
    });
    const comicGinkgo = await session.command("library.importDocument", {
      title: "银杏街旧书店事件簿",
      kind: "comic",
      format: "cbz",
      bytes: [...(await makeComicZip("银杏街旧书店事件簿"))],
    });
    const comicGlass = await session.command("library.importDocument", {
      title: "玻璃花房的机械师",
      kind: "comic",
      format: "cbz",
      bytes: [...(await makeComicZip("玻璃花房的机械师"))],
    });
    const comicTower = await session.command("library.importDocument", {
      title: "雨季信号塔 04",
      kind: "comic",
      format: "cbz",
      bytes: [...(await makeComicZip("雨季信号塔 04"))],
    });

    ids.works = {
      "novel-star": novelStar,
      "novel-harbor": novelHarbor,
      "novel-train": novelTrain,
      "novel-library": novelLibrary,
      "comic-cruiser": comicCruiser,
      "comic-ginkgo": comicGinkgo,
      "comic-glass": comicGlass,
      "comic-tower": comicTower,
    };

    // Anchored notes on the Hero novel
    const note1 = await session.command("notes.create", {
      title: "钟楼停摆与琥珀钥匙伏笔",
      text: "零点三刻表盘泛起琥珀微光，馆长手记明确提示钥匙藏在北侧齿轮夹层，与后文第七站台经纬度呼应。",
      resourceId: novelStar.resourceId,
      tags: ["伏笔", "时间线"],
    });
    const note2 = await session.command("notes.create", {
      title: "怀表慢四分钟的叙事陷阱",
      text: "林澈进门时怀表已慢 4 分钟，加上信笺背面「不要相信任何校准过的标准时」，说明标准时本身被人为改动过。",
      resourceId: novelStar.resourceId,
      tags: ["伏笔", "人物弧光"],
    });
    const note3 = await session.command("notes.create", {
      title: "海事测绘局与星轨徽记",
      text: "沈砚带来的胶片铁盒印着与旧钟楼一致的星轨徽记，证明观测馆地下星象库曾由测绘局共同维护。",
      resourceId: novelStar.resourceId,
      tags: ["世界观", "设定"],
    });
    const note4 = await session.command("notes.create", {
      title: "消失七分钟的共振机关",
      text: "北塔铜钟与码头雾号形成共振后解除气压闸门锁定，将第一章的机械异常与第四章星象库闭环收束。",
      resourceId: novelStar.resourceId,
      tags: ["时间线", "结构复盘"],
    });
    ids.notes = [note1.objectId, note2.objectId, note3.objectId, note4.objectId];

    // Creative Project
    const project = await session.command("project.create", {
      name: "《星穹编年史》第一卷解析",
      goal: "梳理钟楼异变时间线、核心伏笔与人物关系",
    });
    ids.projectId = project.id ?? project.project?.id;

    if (novelStar.workId) {
      await session.command("project.addMaterial", { projectId: ids.projectId, kind: "work", targetId: novelStar.workId });
    }
    if (comicCruiser.workId) {
      await session.command("project.addMaterial", { projectId: ids.projectId, kind: "work", targetId: comicCruiser.workId });
    }
    for (const noteId of ids.notes) {
      await session.command("project.addMaterial", { projectId: ids.projectId, kind: "note", targetId: noteId });
    }

    // Creative Whiteboard with well-spaced groups, clue cards, reference card & non-overlapping labeled edges
    const wb = await session.command("whiteboard.create", {
      projectId: ids.projectId,
      title: "线索与伏笔推演板",
    });
    ids.boardId = wb.board.id;

    await session.command("whiteboard.edit", {
      boardId: ids.boardId,
      label: "seed",
      actions: [
        { type: "addNode", id: "grp_act1", kind: "group", x: 30, y: 30, w: 660, h: 368, data: { title: "第一幕 · 钟楼异变与时间差", color: "pink" } },
        { type: "addNode", id: "grp_motive", kind: "group", x: 770, y: 30, w: 390, h: 368, data: { title: "核心线索与地下星象库", color: "blue" } },
        {
          type: "addNode",
          id: "card_clock",
          kind: "card",
          parentId: "grp_act1",
          x: 56,
          y: 86,
          w: 252,
          h: 118,
          data: { title: "零点三刻铜钟停摆", text: "北区机械钟同时静止 7 分钟，仅观测馆水银气压计保持连续记录。", color: "pink" },
        },
        {
          type: "addNode",
          id: "card_watch",
          kind: "card",
          parentId: "grp_act1",
          x: 404,
          y: 86,
          w: 260,
          h: 118,
          data: { title: "林澈的怀表误差（-4 min）", text: "蜡封信笺警告「不要相信校准过的标准时」，提示时间差是入场密钥。", color: "yellow" },
        },
        {
          type: "addNode",
          id: "ref_note1",
          kind: "ref",
          parentId: "grp_act1",
          x: 156,
          y: 244,
          w: 320,
          h: 122,
          data: { refKind: "note", targetId: note1.objectId, label: "钟楼停摆与琥珀钥匙伏笔", mode: "live" },
        },
        {
          type: "addNode",
          id: "card_key",
          kind: "card",
          parentId: "grp_motive",
          x: 798,
          y: 86,
          w: 336,
          h: 118,
          data: { title: "琥珀钥匙 · 微缩经纬度", text: "齿纹坐标指向废弃的第七站台，串联七年前十月十七日的旧车票。", color: "blue" },
        },
        {
          type: "addNode",
          id: "card_vault",
          kind: "card",
          parentId: "grp_motive",
          x: 798,
          y: 244,
          w: 336,
          h: 122,
          data: { title: "共振闸门与黄铜星盘", text: "北塔铜钟与码头雾号共振解除封锁，揭示馆长保存观测史的动机。", color: "green" },
        },
        { type: "addEdge", id: "edge_1", sourceId: "card_clock", targetId: "card_watch", label: "时间差印证" },
        { type: "addEdge", id: "edge_2", sourceId: "card_watch", targetId: "card_key", label: "指向钥匙" },
        { type: "addEdge", id: "edge_3", sourceId: "ref_note1", targetId: "card_key", label: "手记原文" },
        { type: "addEdge", id: "edge_4", sourceId: "card_key", targetId: "card_vault", label: "终章收束" },
      ],
    });

    await session.command("mindmap.create", {
      projectId: ids.projectId,
      title: "第一卷叙事结构导图",
      rootText: "《星穹编年史》第一卷",
    });
    await session.command("draft.create", {
      projectId: ids.projectId,
      title: "第一卷伏笔回收与时间线评析（初稿）",
    });

    const conv = await session.command("conversation.new", {
      scope: { kind: "project", id: ids.projectId },
    });
    ids.sessionId = conv.sessionId ?? conv.id ?? conv.conversation?.id;
    await session.command("conversation.rename", {
      sessionId: ids.sessionId,
      title: "钟楼伏笔与时间线核查",
    });

    await session.command("settings.setShell", {
      sidebar: { visible: true, width: 242 },
      dock: { visible: true, width: 344, tab: "note" },
      reading: { fontSizePx: 18, lineHeight: 1.85, measurePx: 660, theme: "white", flow: "scroll" },
    });
  } finally {
    await session.close();
  }

  const dbPath = path.join(envOverrides.MANGA_PROFILE_ROOT, "data", "manga.sqlite");
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Expected seeded SQLite database at ${dbPath}`);
  }
  console.log("[shots] Enriching synthetic SQLite (vector covers, model config, auditable chat + live proposal, downloads)...");
  const db = new Database(dbPath);
  try {
    const now = "2026-12-13T10:30:00.000Z";

    // 1. Insert sharp-rendered vector covers & valid SHELF_STATES (`reading`, `finished`, `wishlist`, `on_hold`)
    const insertImage = db.prepare(
      "INSERT OR REPLACE INTO images(hash, media_type, width, height, bytes, payload, source_url, fetched_at, created_at) VALUES (?, 'image/png', 480, 640, ?, ?, NULL, NULL, ?)",
    );
    const insertCover = db.prepare(
      "INSERT OR REPLACE INTO covers(id, work_id, source, provider_id, external_id, content_hash, media_type, width, height, bytes, area, file_name, image_hash, created_at) VALUES (?, ?, 'user', NULL, NULL, ?, 'image/png', 480, 640, ?, 'images', ?, ?, ?)",
    );
    const updateWorkCover = db.prepare(
      "UPDATE works SET cover_id = ?, cover_state = 'user', shelf_state = ?, last_opened_at = ?, updated_at = ? WHERE id = ?",
    );
    const shelfStates = {
      "novel-star": { state: "reading", opened: "2026-12-13T10:25:00.000Z" },
      "novel-harbor": { state: "reading", opened: "2026-12-13T09:50:00.000Z" },
      "novel-train": { state: "finished", opened: "2026-12-12T21:10:00.000Z" },
      "novel-library": { state: "wishlist", opened: null },
      "comic-cruiser": { state: "reading", opened: "2026-12-13T10:12:00.000Z" },
      "comic-ginkgo": { state: "reading", opened: "2026-12-13T08:40:00.000Z" },
      "comic-glass": { state: "on_hold", opened: "2026-12-11T19:00:00.000Z" },
      "comic-tower": { state: "wishlist", opened: null },
    };

    for (const [key, imported] of Object.entries(ids.works)) {
      const workId = imported.workId
        ?? db.prepare("SELECT work_id FROM resources WHERE id = ?").pluck().get(imported.resourceId);
      if (!workId) continue;
      imported.workId = workId;
      const png = covers.get(key);
      const hash = createHash("sha256").update(png).digest("hex");
      const coverId = `cov_${key.replaceAll("-", "_")}`;
      insertImage.run(hash, png.byteLength, png, now);
      insertCover.run(coverId, workId, hash, png.byteLength, `${coverId}.png`, hash, now);
      const meta = shelfStates[key] ?? { state: "reading", opened: null };
      updateWorkCover.run(coverId, meta.state, meta.opened, now, workId);
    }

    // 2. Seed synthetic BYOK text connection (non-routable example.invalid; zero real secrets) so chat composer shows model badge cleanly
    const connId = "conn_demo_reasoner";
    db.prepare(`
      INSERT OR REPLACE INTO provider_connections(
        id, label, adapter_id, protocol, base_url, credential_ref, timeout_ms, purpose, model_id, verified_capabilities_json, created_at
      ) VALUES (?, ?, 'openai-http', 'openai-chat-completions', 'https://api.example.invalid/v1', NULL, 30000, 'text', 'deepseek-reasoner', ?, ?)
    `).run(
      connId,
      "DeepSeek Reasoner (BYOK)",
      JSON.stringify({ streaming: true, toolCalling: true, reasoning: true, contextWindow: 128000 }),
      now,
    );
    db.prepare(
      "INSERT OR REPLACE INTO config(key, revision, value_json) VALUES ('agent.settings', 1, ?)",
    ).run(JSON.stringify({ chat: { connectionId: connId } }));

    // 3. Seed concise, rich auditable Agent conversation run + reasoning + tool steps + LIVE pending ProposalCard
    const runId = "run_audit_demo_01";
    const sessionRow = db.prepare("SELECT grant_handle FROM agent_sessions WHERE id = ?").get(ids.sessionId);
    const grantHandle = sessionRow?.grant_handle ?? "grant_demo";
    const userQuestion = "对照项目里的《星穹编年史》正文与四条笔记，核查「零点三刻停摆」与「琥珀钥匙」的伏笔是否闭合，并提议把白板改个更准确的名字。";
    const reasoningText = [
      "1. 已核对《星穹编年史》第 1–4 章与 4 条锚点笔记：停摆 7 分钟、怀表误差 4 分钟与共振闸门时间线完全一致。",
      "2. 重命名白板属于高影响项目写入操作，需生成待确认的「提议卡」供用户审批后再执行。",
    ].join("\n");
    const assistantAnswer = [
      "已对照原文与全部 4 条项目笔记，**两条核心伏笔已形成完整闭环**：",
      "",
      "- **时间差伏笔**：第一章旧钟楼零点三刻停摆、第二章北区同步静止 7 分钟，最终在第三至四章通过「北塔铜钟 × 码头雾号」共振闸门完成回收。",
      "- **琥珀钥匙坐标**：钥匙齿纹的微缩经纬度直指废弃的第七站台，与七年前十月十七日的旧车票互为印证。",
      "",
      "为避免静默改动白板，我已生成下方**重命名提议卡**，经你确认后才会正式写入：",
    ].join("\n");

    const usageJson = JSON.stringify({
      reasoningElapsedMs: 2400,
      cachedInputTokens: 1840,
      reasoningTokens: 246,
      latencyMs: 2890,
      stopReason: "stop",
      toolSteps: {
        te_read_notes: { startedAt: "2026-12-13T10:28:01.000Z", elapsedMs: 140, summary: "已读取 4 条项目锚点笔记" },
        te_read_novel: { startedAt: "2026-12-13T10:28:02.000Z", elapsedMs: 210, summary: "已定位《星穹编年史》第 1–4 章关键段落" },
      },
    });
    db.prepare(
      "INSERT INTO agent_runs(id, session_id, status, grant_handle, budget_json, input_text, live_text, usage_json, model_id, input_tokens, output_tokens, duration_ms, created_at, updated_at) VALUES (?, ?, 'succeeded', ?, '{}', ?, ?, ?, 'deepseek-reasoner', 2640, 382, 2890, ?, ?)",
    ).run(runId, ids.sessionId, grantHandle, userQuestion, assistantAnswer, usageJson, "2026-12-13T10:28:00.000Z", "2026-12-13T10:28:03.000Z");

    db.prepare(
      "INSERT INTO agent_tool_events(id, run_id, command_id, status, input_summary, result_summary, created_at) VALUES (?, ?, ?, 'executed', ?, ?, ?)",
    ).run("te_read_notes", runId, "notes.list", JSON.stringify({ projectId: ids.projectId }), JSON.stringify({ status: "ok", count: 4 }), "2026-12-13T10:28:01.000Z");
    db.prepare(
      "INSERT INTO agent_tool_events(id, run_id, command_id, status, input_summary, result_summary, created_at) VALUES (?, ?, ?, 'executed', ?, ?, ?)",
    ).run("te_read_novel", runId, "library.readSlice", JSON.stringify({ resourceId: ids.works["novel-star"].resourceId }), JSON.stringify({ status: "ok", chapters: 4 }), "2026-12-13T10:28:02.000Z");

    db.prepare(
      "INSERT INTO agent_messages(id, run_id, role, text, payload_json, created_at) VALUES (?, ?, 'user', ?, ?, ?)",
    ).run("msg_demo_u1", runId, userQuestion, "{}", "2026-12-13T10:28:00.000Z");
    db.prepare(
      "INSERT INTO agent_messages(id, run_id, role, text, payload_json, created_at) VALUES (?, ?, 'assistant', ?, ?, ?)",
    ).run(
      "msg_demo_a1",
      runId,
      assistantAnswer,
      JSON.stringify({
        completed: true,
        reasoning: reasoningText,
        reasoningElapsedMs: 2400,
      }),
      "2026-12-13T10:28:03.000Z",
    );

    // Exact revision hash matching ProposalService.findTargetState so the card renders LIVE (`确认` / `拒绝`)!
    const boardRow = db.prepare("SELECT id, project_id, title, updated_at FROM whiteboards WHERE id = ?").get(ids.boardId);
    const ops = db.prepare(
      "SELECT COUNT(*) AS total, COALESCE(MAX(id), 0) AS maxId, COALESCE(SUM(CASE WHEN undone = 0 THEN 1 ELSE 0 END), 0) AS active FROM creative_ops WHERE doc_kind = 'whiteboard' AND doc_id = ?",
    ).get(ids.boardId);
    const wbNodes = db.prepare(
      "SELECT id, kind, x, y, w, h, z, parent_id, data_json, updated_at FROM whiteboard_nodes WHERE board_id = ? ORDER BY id",
    ).all(ids.boardId);
    const wbEdges = db.prepare(
      "SELECT id, source_id, target_id, label FROM whiteboard_edges WHERE board_id = ? ORDER BY id",
    ).all(ids.boardId);
    const wbRevision = `wb:op${ops.active}:${shortHash({ title: boardRow.title, updatedAt: boardRow.updated_at, ops, nodes: wbNodes, edges: wbEdges })}`;

    const proposalTarget = {
      kind: "whiteboard",
      targetId: ids.boardId,
      title: boardRow.title,
      revision: wbRevision,
    };
    const proposalPreview = {
      title: `重命名白板《${boardRow.title}》`,
      summary: "变更为《第一卷 · 钟楼时间线与伏笔闭环推演》",
      lines: [
        `原名称：${boardRow.title}`,
        "新名称：第一卷 · 钟楼时间线与伏笔闭环推演",
        "影响范围：仅更新白板标题与项目目录显示，保留全部 5 张卡片与 4 条连线",
      ],
      warnings: [],
      irreversible: false,
    };
    db.prepare(
      "INSERT INTO agent_proposals(id, session_id, run_id, project_id, kind, command_id, input_json, preview_json, target_json, reason, status, result_json, created_at, decided_at) VALUES (?, ?, ?, ?, 'rename', 'whiteboard.rename', ?, ?, ?, ?, 'pending', NULL, ?, NULL)",
    ).run(
      "prop_demo_rename_01",
      ids.sessionId,
      runId,
      ids.projectId,
      JSON.stringify({ boardId: ids.boardId, title: "第一卷 · 钟楼时间线与伏笔闭环推演" }),
      JSON.stringify(proposalPreview),
      JSON.stringify(proposalTarget),
      "使白板标题准确反映时间线与伏笔核查结论",
      "2026-12-13T10:28:03.000Z",
    );
    db.prepare("UPDATE agent_sessions SET updated_at = ? WHERE id = ?").run("2026-12-13T10:28:03.000Z", ids.sessionId);

    // 4. Seed authorized temp library path + 3 synthetic Schema v22 acquisition jobs
    const syntheticLibDir = path.join(tempRoot, "synthetic-library");
    fs.mkdirSync(syntheticLibDir, { recursive: true });
    const libPathId = "path_synthetic_comics";
    db.prepare(
      "INSERT OR REPLACE INTO library_paths(id, path, media_kind, auto_scan, created_at, last_scan_at) VALUES (?, ?, 'comic', 1, ?, ?)",
    ).run(libPathId, syntheticLibDir, now, now);

    const insertJob = db.prepare(`
      INSERT INTO acquisition_jobs(
        id, engine, resume_format, source_kind, source_ref, info_hash, name, state,
        paused_from, paused_reason, stage, error_json, path_id, subdir, budget_json,
        total_bytes, selected_bytes, downloaded_bytes, uploaded_bytes,
        seeding, seed_ratio, seed_up_kbps, epoch,
        work_id, source_id, external_ref, external_url, queue_position,
        created_at, updated_at, finished_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const insertEntry = db.prepare(`
      INSERT INTO acquisition_entries(
        job_id, idx, path, length, selected, verified, fingerprint,
        publish_state, target_rel, import_state, resource_id, revision_id, note
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);

    const cruiserWorkId = ids.works["comic-cruiser"].workId;
    const cruiserResId = ids.works["comic-cruiser"].resourceId;
    const starWorkId = ids.works["novel-star"].workId;

    insertJob.run(
      "acq_demo_done", "builtin:rqbit", "rqbit-v1", "magnet", "",
      "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
      "[云海连载] 白昼巡航者 Vol.01 高清图源归档 (CBZ)",
      "done", null, null, null, null, libPathId, "白昼巡航者", "{}",
      184_549_376, 184_549_376, 184_549_376, 42_991_616,
      0, 0.23, 0, 1,
      cruiserWorkId, "dmhy-synthetic", "synthetic-001", null, null,
      "2026-12-13T09:10:00.000Z", "2026-12-13T09:24:00.000Z", "2026-12-13T09:24:00.000Z",
    );
    insertEntry.run(
      "acq_demo_done", 0, "白昼巡航者 Vol.01.cbz", 184_549_376, 1, 1, "sha256:synthetic-cruiser",
      "published", "白昼巡航者/白昼巡航者 Vol.01.cbz", "imported", cruiserResId, null, null,
    );

    insertJob.run(
      "acq_demo_paused", "builtin:rqbit", "rqbit-v1", "magnet", "",
      "b2c3d4e5f60718293a4b5c6d7e8f901234567890",
      "[苍穹文库] 星穹编年史 第一至四卷 插画精校版 + 美术设定集",
      "paused", "downloading", "user", null, null, libPathId, "星穹编年史", "{}",
      633_339_904, 633_339_904, 432_013_312, 68_157_440,
      0, 0.16, 0, 1,
      starWorkId, "dmhy-synthetic", "synthetic-002", null, null,
      "2026-12-13T09:45:00.000Z", "2026-12-13T10:15:00.000Z", null,
    );
    insertEntry.run("acq_demo_paused", 0, "Vol.01 钟楼的琥珀（插画精校版）.epub", 168_820_736, 1, 1, null, "none", null, "pending", null, null, null);
    insertEntry.run("acq_demo_paused", 1, "Vol.02 雾港潮汐（插画精校版）.epub", 182_452_224, 1, 1, null, "none", null, "pending", null, null, null);
    insertEntry.run("acq_demo_paused", 2, "星穹世界观美术设定集.pdf", 282_066_944, 1, 0, null, "none", null, "pending", null, null, null);

    insertJob.run(
      "acq_demo_queued", "builtin:rqbit", "rqbit-v1", "torrent", "",
      "c3d4e5f60718293a4b5c6d7e8f901234567890ab",
      "[秋枫漫画] 银杏街旧书店事件簿 Vol.01–03 全彩番外篇",
      "queued", null, null, null, null, libPathId, "银杏街旧书店", "{}",
      318_767_104, 318_767_104, 0, 0,
      0, 0, 0, 1,
      ids.works["comic-ginkgo"].workId, null, null, null, 1,
      "2026-12-13T10:20:00.000Z", "2026-12-13T10:20:00.000Z", null,
    );
    insertEntry.run("acq_demo_queued", 0, "银杏街旧书店事件簿 番外全彩篇.cbz", 318_767_104, 1, 0, null, "none", null, "pending", null, null, null);
  } finally {
    db.close();
  }

  return ids;
}

async function dismissToasts(page) {
  for (const selector of ['[data-testid="toast-notice-close"]', '[data-testid="toast-error-close"]']) {
    const btn = page.locator(selector).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click().catch(() => {});
      await page.waitForTimeout(150);
    }
  }
}

async function waitSettled(page, extraMs = 450) {
  await dismissToasts(page);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const imgs = [...document.querySelectorAll("img")];
    await Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : img.decode().catch(() => {}))));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(extraMs);
}

async function saveShot(session, filename) {
  fs.mkdirSync(assetsDir, { recursive: true });
  const target = path.join(assetsDir, filename);
  await waitSettled(session.page);
  await session.captureWindowPng(target);
  const meta = await sharp(target).metadata();
  if (!meta.width || !meta.height) {
    throw new Error(`Captured screenshot ${filename} is empty or unreadable`);
  }
  console.log(`[shots] Saved docs/assets/${filename} (${meta.width}x${meta.height}, ${fs.statSync(target).size} bytes)`);
}

async function ensureDockState(page, wantVisible) {
  const dockVisible = await page.locator('[data-testid="shell-dock"] [data-testid="dock-panel"]').isVisible().catch(() => false);
  if (dockVisible !== wantVisible) {
    const toggle = page.locator('[data-testid="shell-dock-toggle"]').first();
    if (await toggle.isVisible().catch(() => false)) {
      await toggle.click();
      await page.waitForTimeout(350);
    }
  }
}

async function captureAllShots(ids, envOverrides) {
  console.log("[shots] Pass 2: launching live Electron app to capture 6 crisp 1440x900 screenshots...");
  const session = await launchElectronSession(envOverrides, { needPaint: true });
  const { page } = session;
  try {
    // 1. Hero Workspace Light (`hero-workspace-light.png`)
    // Open the signature novel in the main reading pane + docked sidebar + Contextual Right Dock (`笔记`).
    await session.command("settings.setShell", {
      sidebar: { visible: true, width: 242 },
      dock: { visible: true, width: 356, tab: "note" },
      reading: { fontSizePx: 18, lineHeight: 1.85, measurePx: 640, theme: "white", flow: "scroll" },
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="shelf-all"]', { timeout: 20_000 });
    await page.locator('[data-testid="shelf-all"]').getByText("星穹编年史").first().click();
    await page.waitForSelector('[data-testid="work-read"]', { timeout: 15_000 });
    await page.locator('[data-testid="work-read"]').click();
    await page.waitForTimeout(900);
    await page.locator('[data-testid="nav-home"]').click();
    await page.waitForTimeout(300);
    await ensureDockState(page, true);
    const noteDockTab = page.locator('[data-testid="shell-dock"] [data-testid="dock-tabs"]').first();
    if (await noteDockTab.isVisible().catch(() => false)) {
      await noteDockTab.selectOption("note");
      await page.waitForTimeout(350);
    }
    await saveShot(session, "hero-workspace-light.png");

    // 2. Hero Workspace Dark (`hero-workspace-dark.png`)
    // Persist reading theme = "night", reload so the Novel Reader paints its true dark paper surface,
    // and activate `:root[data-theme="dark"]` for full dark shell + dark reader + dark right dock!
    await session.command("settings.setShell", {
      sidebar: { visible: true, width: 242 },
      dock: { visible: true, width: 356, tab: "note" },
      reading: { fontSizePx: 18, lineHeight: 1.85, measurePx: 640, theme: "night", flow: "scroll" },
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="nav-home"]', { timeout: 20_000 });
    await page.waitForTimeout(900);
    await ensureDockState(page, true);
    const noteDockTabDark = page.locator('[data-testid="shell-dock"] [data-testid="dock-tabs"]').first();
    if (await noteDockTabDark.isVisible().catch(() => false)) {
      await noteDockTabDark.selectOption("note");
      await page.waitForTimeout(250);
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "dark");
    });
    await page.waitForTimeout(500);
    await saveShot(session, "hero-workspace-dark.png");

    // Restore light theme for feature screenshots
    await session.command("settings.setShell", {
      reading: { theme: "white" },
    });
    await page.evaluate(() => {
      document.documentElement.removeAttribute("data-theme");
    });
    await page.waitForTimeout(250);

    // 3. Unified Library Shelf (`library-shelf.png`)
    // Captured after opening the novel so sidebar `最近` is also populated cleanly.
    await page.locator('[data-testid="sidebar-entry-library"]').click();
    await page.waitForSelector('[data-testid="shelf-all"]', { timeout: 20_000 });
    await page.waitForSelector('[data-testid="shelf-all"] img', { timeout: 15_000 }).catch(() => {});
    await ensureDockState(page, false);
    await page.waitForTimeout(300);
    await saveShot(session, "library-shelf.png");

    // 4. Auditable AI Agent Chat (`agent-chat-audit.png`)
    // Captured BEFORE whiteboard view so whiteboard's revision stays pristine & Proposal Card is LIVE (`确认` / `拒绝`)!
    await page.locator('[data-testid="nav-conversation"]').click();
    await page.waitForTimeout(450);
    await page.locator("aside").getByText("钟楼伏笔与时间线核查").first().click();
    await page.waitForTimeout(900);
    await ensureDockState(page, false);
    await page.evaluate(() => {
      const proposal = document.querySelector('[data-testid*="proposal"]');
      if (proposal) proposal.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
    await page.waitForTimeout(350);
    await saveShot(session, "agent-chat-audit.png");

    // 5. Creative Whiteboard (`creative-whiteboard.png`)
    await page.locator('[data-testid="nav-whiteboard"]').click();
    await page.waitForTimeout(450);
    await page.locator("aside").getByText("线索与伏笔推演板").first().click();
    await page.waitForSelector('[data-testid="whiteboard-board"]', { timeout: 20_000 });
    await ensureDockState(page, false);
    const fitBtn = page.locator(".react-flow__controls-fitview").first();
    if (await fitBtn.isVisible().catch(() => false)) {
      await fitBtn.click();
      await page.waitForTimeout(350);
      const zoomIn = page.locator(".react-flow__controls-zoomin").first();
      if (await zoomIn.isVisible().catch(() => false)) {
        await zoomIn.click();
        await page.waitForTimeout(250);
      }
    }
    await saveShot(session, "creative-whiteboard.png");

    // 6. Built-in Downloads Manager (`downloads-manager.png`)
    await page.locator('[data-testid="nav-downloads"]').click();
    await page.waitForTimeout(400);
    const dlManage = page.locator('[data-testid="sidebar-manage"]').first();
    if (await dlManage.isVisible().catch(() => false)) {
      await dlManage.click();
    }
    await page.waitForSelector('[data-testid="page-downloads"]', { timeout: 20_000 });
    await ensureDockState(page, false);
    await page.waitForTimeout(350);
    await saveShot(session, "downloads-manager.png");
  } finally {
    await session.close();
  }
}

async function main() {
  await ensureDesktopViteBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "manga-docs-shots-"));
  const profileRoot = path.join(tempRoot, "profile");
  const docsDir = path.join(tempRoot, "documents");
  const downloadsDir = path.join(tempRoot, "downloads");
  const localAppData = path.join(tempRoot, "localappdata");
  const appData = path.join(tempRoot, "appdata");
  for (const dir of [profileRoot, docsDir, downloadsDir, localAppData, appData]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Provide an existing file path for MANGA_RQBIT_BIN when dev cache has no rqbit binary;
  // MANGA_OFFLINE_LOCK=1 guarantees zero transfer processes or network connections are started.
  const devRqbit = path.join(repoRoot, "dist", "tools", "rqbit", process.platform === "win32" ? "rqbit.exe" : "rqbit");
  const rqbitStub = path.join(tempRoot, process.platform === "win32" ? "rqbit.exe" : "rqbit");
  if (!fs.existsSync(devRqbit)) {
    fs.writeFileSync(rqbitStub, "");
  }

  const envOverrides = {
    MANGA_PROFILE_ROOT: profileRoot,
    MANGA_POINTER_FILE: path.join(tempRoot, "pointer.json"),
    MANGA_DOCUMENTS_DIR: docsDir,
    MANGA_DOWNLOADS_DIR: downloadsDir,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
    MANGA_RQBIT_BIN: fs.existsSync(devRqbit) ? devRqbit : rqbitStub,
  };

  try {
    const ids = await seedSyntheticProfile(tempRoot, envOverrides);
    await captureAllShots(ids, envOverrides);
    console.log("[shots] All 6 screenshots captured successfully into docs/assets/.");
  } catch (err) {
    console.error("[shots] FAILED:", err);
    process.exitCode = 1;
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch (cleanupErr) {
      console.warn(`[shots] Temp cleanup warning (${tempRoot}): ${cleanupErr.message}`);
    }
  }
}

await main();
