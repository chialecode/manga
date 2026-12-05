import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Camera, ChevronLeft, ChevronRight, Crop, Fullscreen, Maximize2, Minimize2, Minus, MoreHorizontal, NotebookPen, Plus, Shrink, Sparkles, X } from "lucide-react";
import { chordLabel } from "@manga/contracts/keys";
import type { Translator } from "@manga/i18n";
import { SelectionBubble } from "../components/capture/selection-bubble.tsx";
import { captureBridge, useCaptureActions } from "../lib/capture-bridge.ts";
import type { SourceCard } from "../lib/types.ts";
import {
  buildSpreads, comicKeyAction, effectiveAnimation, pageBoxes, prefetchPages, spreadIndexOf, stepSpread, stripLayout, tapAction, topPageOfStrip, visibleStripRange, visualOrder,
  type ComicAnimation, type ComicDirection, type ComicFit, type ComicLayout, type ComicPageInfo, type Region, type Size,
} from "./comic-model.ts";
import { ComicPageView } from "./comic-page.tsx";
import { ComicMorePopup } from "./comic-more-popup.tsx";
import { SourceBanner } from "./source-banner.tsx";
import { isTypingTarget, useFullscreen, usePrefersReducedMotion } from "./use-fullscreen.ts";
import { useWindowFullscreen } from "./window-fullscreen.tsx";
import { useAutoHide } from "../reader/use-auto-hide.ts";
import { EditableNumber } from "./editable-number.tsx";
import { usePageSources } from "./use-page-sources.ts";
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, roundZoom, useComicZoom } from "./use-comic-zoom.ts";
import { captureBus } from "../voice/capture-bus.ts";
import { captureImage, captureSpread, type PageDrawing } from "./screenshot-capture.ts";
import type { ScreenshotPort } from "../hooks/use-screenshots.tsx";
import { readerContext } from "../lib/reader-context.ts";
import { useTab } from "../workspace/tab-context.tsx";
import { useKeyTable } from "../lib/key-table.tsx";
import { quoteTags, useQuoteTags, type QuoteTag } from "../lib/quote-tags.ts";

type T = Translator["t"];

export type ComicDoc = {
  resourceId: string;
  revisionId: string;
  title: string;
  /** The book's own reading direction when it declares one (ComicInfo). */
  direction: ComicDirection | null;
  /** The work this book belongs to, when it has one; the Agent pane lists related works from it. */
  workId?: string | null;
  available: boolean;
  warnings: string[];
  pages: ComicPageInfo[];
};

export type ComicSettings = {
  direction: ComicDirection;
  layout: ComicLayout;
  coverAlone: boolean;
  fit: ComicFit;
  zoom: number;
  autoFlipSeconds: number;
  animation: ComicAnimation;
};

/** Where a note's source points: the page, and the region of it when the note framed one. `nonce` re-applies the same target. */
export type ComicFocus = { pageId: string; region?: Region; nonce: number; /** The reader has gone there; a reader mounted again starts from where the viewer is. */ applied?: boolean };

const FALLBACK_VIEWPORT: Size = { width: 1000, height: 700 };
const STAGE_PADDING = 16;
const STRIP_GAP = 8;
const PROGRESS_DELAY_MS = 700;

export function ComicReader(props: {
  t: T;
  doc: ComicDoc;
  settings: ComicSettings;
  onSettings: (patch: Partial<ComicSettings>) => void;
  startPageId?: string | null;
  focus?: ComicFocus | null;
  onFocusApplied?: (nonce: number) => void;
  sourceCard?: SourceCard | null;
  /** Offered while the work is not linked to an online entry. */
  onMatch?: () => void;
  /** The last page's "back": the title bar's back button does the same. */
  onBack: () => void;
  /** The next volume in this work, offered as a click-only button on the last-page end card (A-150). */
  next?: { resourceId: string; title: string } | null;
  onNext?: () => void;
  /** The pages now on screen, in reading order. The host records them as read once the reader has stayed. */
  /** `consumed: false` keeps only the place, for leaving before the pages have counted as read; the book is named then because the host may already have let go of it. */
  onPage: (pageIds: string[], consumed?: boolean, book?: { resourceId: string; revisionId: string }) => void;
  onBackToNote: () => void;
  onRepair: () => void;
  /** Saving what is on screen, or the framed region, as a picture at the size of the original (the host puts it in the folder of the work). */
  screenshots?: ScreenshotPort;
}) {
  const { t, doc, settings } = props;
  const pages = doc.pages;
  const direction: ComicDirection = doc.direction ?? settings.direction;
  const layout = settings.layout;
  const [directionOverride, setDirectionOverride] = useState<ComicDirection | null>(null);
  const reading = directionOverride ?? direction;
  const reduced = usePrefersReducedMotion();
  const animation = effectiveAnimation(settings.animation, reduced);

  const root = useRef<HTMLElement>(null);
  /** The frame is sized by the layout alone; it is what gets measured. The stage inside it scrolls and holds the pages. */
  const frame = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  /** The bar below. In a full window or screen it floats over the bottom of the frame, and what else floats there (the last-page prompt) is lifted by its height. */
  const footer = useRef<HTMLElement>(null);
  const moreAnchor = useRef<HTMLButtonElement>(null);
  const [footerH, setFooterH] = useState(0);
  const { fullscreen, toggle: toggleFullscreen } = useFullscreen(root);
  const windowFull = useWindowFullscreen();
  const tab = useTab();
  const [viewport, setViewport] = useState<Size>(FALLBACK_VIEWPORT);
  const [scrollTop, setScrollTop] = useState(0);
  const [pageIndex, setPageIndex] = useState(() => {
    const found = props.startPageId ? pages.findIndex((page) => page.id === props.startPageId) : -1;
    return Math.max(0, found);
  });
  const [step, setStep] = useState<1 | -1>(1);
  const [selecting, setSelecting] = useState(false);
  // A framed region is a quote tag for the right pane (the reader only reads); the frame stays drawn while that tag is there.
  const [drawn, setDrawn] = useState<{ pageIndex: number; region: Region } | null>(null);
  const tags = useQuoteTags(doc.resourceId);
  const draft = drawn && tags.some((tag) => tag.kind === "region" && tag.pageId === pages[drawn.pageIndex]?.id) ? drawn : null;
  const [highlight, setHighlight] = useState<{ pageIndex: number; region: Region } | null>(null);
  const [autoOn, setAutoOn] = useState(false);
  const [ended, setEnded] = useState(false);
  const [more, setMore] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [regionAnchor, setRegionAnchor] = useState<{ x: number; y: number } | null>(null);
  const captureActions = useCaptureActions();
  const showOnTopLayer = useCallback((node: HTMLDivElement | null) => {
    try { if (node && typeof node.showPopover === "function" && !node.matches(":popover-open")) node.showPopover(); } catch { /* shown in place */ }
  }, []);
  const immersive = fullscreen || windowFull.active;
  const controls = useAutoHide(root, { enabled: immersive, hold: more || menuAt !== null, wakeOnAnyPointerMove: true });
  const [failed, setFailed] = useState<Record<string, true>>({});
  const retried = useRef(new Set<string>());
  // A page that was forgotten is asked for again on the next pass.
  const [tick, setTick] = useState(0);

  const spreads = useMemo(() => buildSpreads(pages, layout, settings.coverAlone), [pages, layout, settings.coverAlone]);
  const spreadIndex = Math.max(0, spreadIndexOf(spreads, pageIndex));
  const spread = spreads[spreadIndex];
  const strip = layout === "strip";

  const ids = useMemo(() => pages.map((page) => page.id), [pages]);
  const { sources, load, forget } = usePageSources({ resourceId: doc.resourceId, revisionId: doc.revisionId, pageIds: ids }, strip ? 40 : 24);

  const goRef = useRef<(delta: 1 | -1) => void>(() => undefined);
  const { zoom, applyZoom, anchored } = useComicZoom({
    stage,
    settingsZoom: settings.zoom,
    strip,
    selecting,
    onZoom: (next) => props.onSettings({ zoom: next }),
    onStep: (delta) => goRef.current(delta),
    onStripScrollTop: setScrollTop,
  });

  // The frame's size drives every fit. It is not changed by what the stage holds, so a page that is bigger or smaller than the
  // frame (zoom) cannot change the size the next page is fitted to. Before it is measured (and in a test with no layout) a plain window is assumed.
  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const measure = () => {
      // The stage keeps the room of a classic scrollbar whether or not one is shown (scrollbar-gutter in the stylesheet), so what it takes
      // is the same for every page and is taken off here; the fit never depends on what the stage holds.
      const bar = stage.current ? Math.max(0, stage.current.offsetWidth - stage.current.clientWidth) : 0;
      const width = node.clientWidth - STAGE_PADDING - bar;
      const height = node.clientHeight - STAGE_PADDING;
      setViewport(width > 0 && height > 0 ? { width, height } : FALLBACK_VIEWPORT);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const node = footer.current;
    if (!node) return;
    const measure = () => setFooterH(node.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const stripWidth = useMemo(() => {
    if (!strip) return 0;
    const natural = pages.find((page) => page.width > 0)?.width ?? 800;
    return Math.max(120, Math.round((settings.fit === "original" ? natural : Math.min(viewport.width, 960)) * zoom));
  }, [strip, pages, settings.fit, zoom, viewport.width]);
  const stripBoxes = useMemo(() => (strip ? stripLayout(pages, stripWidth, STRIP_GAP) : null), [strip, pages, stripWidth]);

  // ---- the recorder hears which page this is, as soon as it changes ----
  const announcedPage = useRef<string | null>(null);
  const currentPageId = pages[pageIndex]?.id ?? null;
  useEffect(() => {
    if (!currentPageId) return;
    const first = announcedPage.current === null;
    announcedPage.current = currentPageId;
    captureBus.emit({ reason: first ? "resource_change" : "page", resourceId: doc.resourceId, resourceRevisionId: doc.revisionId, locator: { kind: "image", pageId: currentPageId } }, tab.tabId);
  }, [currentPageId, doc.resourceId, doc.revisionId, tab.tabId]);
  useEffect(() => () => captureBus.clear(doc.resourceId, tab.tabId), [doc.resourceId, tab.tabId]);

  // ---- the Agent's right pane hears the page too, to offer it as context ----
  useEffect(() => {
    if (!currentPageId) return;
    readerContext.set({ kind: "comic", resourceId: doc.resourceId, revisionId: doc.revisionId, title: doc.title, workId: doc.workId ?? null, pageId: currentPageId, pageNumber: pageIndex + 1, pageCount: pages.length }, tab.tabId);
  }, [currentPageId, pageIndex, pages.length, doc.resourceId, doc.revisionId, doc.title, doc.workId, tab.tabId]);
  useEffect(() => () => { readerContext.clear(doc.resourceId, tab.tabId); quoteTags.clearFor(doc.resourceId); }, [doc.resourceId, tab.tabId]);

  // ---- loading: the shown pages first, then a few ahead and one behind ----
  useEffect(() => {
    if (!pages.length) return;
    if (strip && stripBoxes) {
      const range = visibleStripRange(stripBoxes.tops, stripBoxes.heights, scrollTop, viewport.height, viewport.height);
      const want = Array.from({ length: Math.max(0, range.last - range.first + 1) }, (_, offset) => range.first + offset);
      void load(want);
      return;
    }
    if (!spread) return;
    let stale = false;
    const shown = spread.pages;
    const ahead = prefetchPages(spreads, spreadIndex);
    void load(shown, [...shown, ...ahead]).then(() => { if (!stale) return load(ahead, [...shown, ...ahead]); });
    return () => { stale = true; };
  }, [pages.length, strip, stripBoxes, scrollTop, viewport.height, spread, spreads, spreadIndex, load, tick]);

  // ---- progress: record the pages on screen once the reader has stayed on them ----
  const onPage = useRef(props.onPage);
  onPage.current = props.onPage;
  const bookRef = useRef(props.doc);
  bookRef.current = props.doc;
  const lastShown = useRef<string[]>([]);
  const recordedKey = useRef("");
  useEffect(() => {
    if (!pages.length) return;
    const shown = (strip ? [pageIndex] : (spread ? visualOrder(spread, "ltr") : [])).map((index) => pages[index]!.id);
    lastShown.current = shown;
    const timer = window.setTimeout(() => { recordedKey.current = shown.join(); onPage.current(shown); }, PROGRESS_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [pageIndex, strip, spread, pages]);
  // Leaving before the delay is over still keeps the place, though the pages do not count as read.
  useEffect(() => () => {
    const shown = lastShown.current;
    if (shown.length && recordedKey.current !== shown.join()) onPage.current(shown, false, { resourceId: bookRef.current.resourceId, revisionId: bookRef.current.revisionId });
  }, []);

  // ---- navigation ----
  const scrollToPage = useCallback((index: number) => {
    const node = stage.current;
    if (!node || !stripBoxes) return;
    node.scrollTop = stripBoxes.tops[index] ?? 0;
    setScrollTop(node.scrollTop);
  }, [stripBoxes]);

  const jump = useCallback((index: number) => {
    const clamped = Math.min(Math.max(0, index), Math.max(0, pages.length - 1));
    setEnded(false);
    setStep(clamped >= pageIndex ? 1 : -1);
    setPageIndex(clamped);
    if (strip) scrollToPage(clamped);
  }, [pages.length, pageIndex, strip, scrollToPage]);

  const go = useCallback((delta: 1 | -1) => {
    if (!pages.length) return;
    if (strip) {
      const target = Math.min(pages.length - 1, Math.max(0, pageIndex + delta));
      if (delta > 0 && pageIndex >= pages.length - 1) { setEnded(true); return; }
      jump(target);
      return;
    }
    const nextSpread = stepSpread(spreads, spreadIndex, delta);
    if (nextSpread === spreadIndex) {
      if (delta > 0) setEnded(true);
      return;
    }
    setEnded(false);
    setStep(delta);
    setPageIndex(spreads[nextSpread]!.pages[0]!);
    stage.current?.scrollTo?.(0, 0);
  }, [pages.length, strip, pageIndex, spreads, spreadIndex, jump]);
  goRef.current = go;

  /** The key reaches the capture that is defined further down. */
  const shotRef = useRef<(() => Promise<void>) | null>(null);
  // A key or a timer reads the latest navigation without re-binding.
  const latest = useRef({ go, jump, ended, toggleFullscreen, zoom, applyZoom, more, menuAt, selecting, drawn });
  latest.current = { go, jump, ended, toggleFullscreen, zoom, applyZoom, more, menuAt, selecting, drawn };

  const stripSnapRef = useRef({ pageIndex, stripBoxes });
  stripSnapRef.current = { pageIndex, stripBoxes };
  useEffect(() => {
    // The wheel's own placing of the page is not undone by the snap that keeps a page in view across layouts.
    if (anchored.current) return;
    // Leaving strip mode and coming back must land on the same page.
    const boxes = stripSnapRef.current.stripBoxes;
    if (strip && stage.current && boxes) {
      stage.current.scrollTop = boxes.tops[stripSnapRef.current.pageIndex] ?? 0;
      setScrollTop(stage.current.scrollTop);
    }
  }, [strip, stripWidth, anchored]);

  // Reaching a note's source: show the page, and the region when it framed one.
  const focusRef = useRef({ focus: props.focus, onFocusApplied: props.onFocusApplied });
  focusRef.current = { focus: props.focus, onFocusApplied: props.onFocusApplied };
  const focusNonce = props.focus?.nonce;
  const focusPageId = props.focus?.pageId;
  useEffect(() => {
    const focus = focusRef.current.focus;
    if (!focus || focus.applied) return;
    const index = pages.findIndex((page) => page.id === focus.pageId);
    if (index < 0) return;
    latest.current.jump(index);
    setHighlight(focus.region ? { pageIndex: index, region: focus.region } : null);
    focusRef.current.onFocusApplied?.(focus.nonce);
  }, [focusNonce, focusPageId, pages]);

  // The source highlight belongs to its page; turning away from it removes it.
  useEffect(() => {
    if (!highlight) return;
    const visible = strip ? Math.abs(highlight.pageIndex - pageIndex) <= 1 : spread?.pages.includes(highlight.pageIndex);
    if (!visible) setHighlight(null);
  }, [highlight, strip, pageIndex, spread]);

  const onStripScroll = (event: { currentTarget: HTMLDivElement }) => {
    if (!stripBoxes) return;
    const top = event.currentTarget.scrollTop;
    setScrollTop(top);
    const index = topPageOfStrip(stripBoxes.tops, stripBoxes.heights, top);
    setPageIndex((current) => (current === index ? current : index));
  };

  // ---- keyboard ----
  const keys = useKeyTable();
  const keysRef = useRef(keys);
  keysRef.current = keys;
  // Put on in the commit that makes the tab the focused one, so that a key pressed at once is not lost.
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target) || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"]')) return;
      const action = comicKeyAction(event, reading, layout, keysRef.current);
      if (!action) return;
      const current = latest.current;
      if (action === "next") current.go(1);
      else if (action === "prev") current.go(-1);
      else if (action === "first") current.jump(0);
      else if (action === "last") current.jump(pages.length - 1);
      else if (action === "zoomIn") current.applyZoom(Math.min(ZOOM_MAX, roundZoom(current.zoom + ZOOM_STEP)));
      else if (action === "zoomOut") current.applyZoom(Math.max(ZOOM_MIN, roundZoom(current.zoom - ZOOM_STEP)));
      else if (action === "zoomReset") current.applyZoom(1);
      else if (action === "fullscreen") current.toggleFullscreen();
      else if (action === "screenshot") void shotRef.current?.();
      else if (action === "escape") {
        if (current.menuAt) setMenuAt(null);
        else if (current.more) setMore(false);
        else if (current.selecting || current.drawn || current.ended) { setSelecting(false); setDrawn(null); setEnded(false); }
        else return;
      } else return;
      event.preventDefault();
    };
    // Only the focused tab answers the keys (A-94).
    if (!tab.focused) return;
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reading, layout, pages.length, tab.focused]);

  // ---- auto flip ----
  useEffect(() => {
    if (!autoOn || !tab.visible || settings.autoFlipSeconds <= 0 || selecting || draft) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      const current = latest.current;
      if (current.ended) { setAutoOn(false); return; }
      current.go(1);
    }, settings.autoFlipSeconds * 1000);
    return () => window.clearInterval(timer);
  }, [autoOn, tab.visible, settings.autoFlipSeconds, selecting, draft]);
  useEffect(() => { if (ended) setAutoOn(false); }, [ended]);

  // ---- page sources that failed to show ----
  const onFail = useCallback((pageId: string) => {
    // One quiet retry with a fresh handle (an expired one is the usual cause); a second failure shows the placeholder.
    if (!retried.current.has(pageId)) {
      retried.current.add(pageId);
      forget(pageId);
      setTick((value) => value + 1);
      return;
    }
    setFailed((current) => ({ ...current, [pageId]: true }));
  }, [forget]);
  const onRetry = useCallback((pageId: string) => {
    retried.current.delete(pageId);
    setFailed((current) => {
      const next = { ...current };
      delete next[pageId];
      return next;
    });
    forget(pageId);
    setTick((value) => value + 1);
  }, [forget]);
  useEffect(() => { setFailed({}); retried.current.clear(); }, [doc.revisionId]);

  const onRegion = useCallback((index: number, region: Region) => {
    setDrawn({ pageIndex: index, region });
    quoteTags.put({ kind: "region", resourceId: doc.resourceId, revisionId: doc.revisionId, pageId: pages[index]!.id, pageNumber: index + 1, region, label: t("chat.tag.region", { page: index + 1 }) });
  }, [doc.resourceId, doc.revisionId, pages, t]);

  // Scope region capture to currently visible page(s) so turning away from a framed region screenshots the visible page instead of failing.
  const visibleDraft = draft && (strip ? Math.abs(draft.pageIndex - pageIndex) <= 1 : Boolean(spread?.pages.includes(draft.pageIndex))) ? draft : null;

  // ---- a screenshot of the page, the spread, or the framed region ----
  // The picture is the page's own pixels, not what the window shows of them: a page fitted small is captured at its original size.
  const shooting = useRef(false);
  const takeScreenshot = useCallback(async () => {
    const port = props.screenshots;
    const rootNode = stage.current;
    if (!port || !rootNode || shooting.current || pages.length === 0) return;
    const drawingOf = (index: number): PageDrawing | null => {
      const node = Array.from(rootNode.querySelectorAll("[data-page-id]")).find((entry) => entry.getAttribute("data-page-id") === pages[index]!.id);
      const drawnEl = node?.querySelector("img.comic-image, canvas.comic-pdf") ?? null;
      return drawnEl instanceof HTMLImageElement || drawnEl instanceof HTMLCanvasElement ? drawnEl : null;
    };
    shooting.current = true;
    try {
      const region = visibleDraft && drawingOf(visibleDraft.pageIndex) ? visibleDraft : null;
      const shown = region ? [region.pageIndex] : strip ? [pageIndex] : (spread ? [...spread.pages] : []);
      const drawings = shown.map(drawingOf);
      if (shown.length === 0 || drawings.some((entry) => entry === null)) { port.fail("no-frame"); return; }
      const pictures = drawings as PageDrawing[];
      // A spread is drawn left to right as it is seen, which for right-to-left reading is the reverse of the order the pages are read in.
      const seen = !region && spread && shown.length > 1 ? visualOrder(spread, reading) : shown;
      const shot = region ? await captureImage(pictures[0]!, region.region) : pictures.length > 1 ? await captureSpread(seen.map((index) => pictures[shown.indexOf(index)]!)) : await captureImage(pictures[0]!);
      if ("failure" in shot) { port.fail(shot.failure); return; }
      const first = pages[shown[0]!]!;
      await port.save({
        resourceId: doc.resourceId, resourceRevisionId: doc.revisionId, data: shot.data,
        comic: {
          pageId: first.id, pageIndex: shown[0]!, pageLabel: String(shown[0]! + 1), direction: reading === "rtl" ? "rtl" : strip ? "vertical" : "ltr",
          ...(shown.length > 1 ? { spreadPageIds: shown.map((index) => pages[index]!.id) } : {}),
          ...(region ? { region: region.region } : {}),
        },
      });
    } finally {
      shooting.current = false;
    }
  }, [props.screenshots, pages, visibleDraft, strip, pageIndex, spread, reading, doc.resourceId, doc.revisionId]);

  shotRef.current = takeScreenshot;

  // Expose screenshot action to right-side capture surfaces (EdgeHandle & right-dock Composer).
  const shotLabel = visibleDraft ? t("screenshot.region") : t("screenshot.page");
  useEffect(() => {
    if (!props.screenshots) return;
    captureBridge.register({
      kind: "comic",
      resourceId: doc.resourceId,
      label: shotLabel,
      disabled: pages.length === 0,
      take: () => shotRef.current?.(),
    }, tab.tabId);
    return () => captureBridge.unregister(doc.resourceId, tab.tabId);
  }, [props.screenshots, doc.resourceId, shotLabel, pages.length, tab.tabId]);

  useEffect(() => {
    if (!menuAt) return;
    const close = () => setMenuAt(null);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuAt]);

  // Measure the drawn region rectangle so the floating SelectionBubble tracks it cleanly.
  useLayoutEffect(() => {
    if (!visibleDraft || !stage.current) { setRegionAnchor(null); return; }
    const rect = stage.current.querySelector<HTMLElement>('[data-testid="comic-region-rect"]')?.getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) {
      setRegionAnchor({ x: rect.left + rect.width / 2, y: Math.max(56, rect.top - 8) });
    } else {
      setRegionAnchor({ x: (window.innerWidth || 1280) / 2, y: 120 });
    }
  }, [visibleDraft, scrollTop, zoom, viewport.width, viewport.height]);

  const buildRegionTag = (entry: { pageIndex: number; region: Region }): QuoteTag => ({
    id: `region:${doc.resourceId}`,
    kind: "region",
    resourceId: doc.resourceId,
    revisionId: doc.revisionId,
    pageId: pages[entry.pageIndex]!.id,
    pageNumber: entry.pageIndex + 1,
    region: entry.region,
    label: t("chat.tag.region", { page: entry.pageIndex + 1 }),
  });

  const quickNoteKey = keys["global.quickNote"]?.[0] ? chordLabel(keys["global.quickNote"]![0]!) : "N";
  const shotKey = keys["comic.screenshot"]?.[0] ? chordLabel(keys["comic.screenshot"]![0]!) : "S";
  const openContextMenu = (clientX: number, clientY: number) => {
    const menuWidth = 190;
    const menuHeight = 140;
    const maxX = Math.max(8, (window.innerWidth || 1280) - menuWidth - 8);
    const maxY = Math.max(8, (window.innerHeight || 720) - menuHeight - 8);
    setMenuAt({ x: Math.max(8, Math.min(clientX, maxX)), y: Math.max(8, Math.min(clientY, maxY)) });
  };

  // ---- render ----
  const boxes = spread ? pageBoxes(settings.fit, spread.pages.map((index) => pages[index]!), viewport, zoom) : [];
  const visual = spread ? visualOrder(spread, reading) : [];
  const total = pages.length;
  const shownPages = strip ? [pageIndex] : (spread?.pages ?? []);
  const first = (shownPages[0] ?? 0) + 1;
  const last = (shownPages[shownPages.length - 1] ?? 0) + 1;
  const position = shownPages.length > 1 ? t("comic.positionPair", { from: first, to: last, total }) : t("comic.position", { page: first, total });
  const missingCount = pages.filter((page) => !page.ok).length;
  const atLast = pageIndex >= total - 1 || (!strip && spreadIndex >= spreads.length - 1);
  const rtl = reading === "rtl";
  const prevButton = (
    <button type="button" className="icon-button" data-testid="comic-prev" aria-label={t("comic.prevPage")} title={t("comic.prevPage")} disabled={pageIndex <= 0} onClick={() => go(-1)}>
      {rtl ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
    </button>
  );
  const nextButton = (
    <button type="button" className="icon-button" data-testid="comic-next" aria-label={t("comic.nextPage")} title={t("comic.nextPage")} disabled={atLast} onClick={() => go(1)}>
      {rtl ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
    </button>
  );
  const pageView = (index: number, size: Size) => (
    <ComicPageView
      key={pages[index]!.id}
      t={t}
      page={pages[index]!}
      source={sources[pages[index]!.id]}
      failed={failed[pages[index]!.id] === true}
      size={size}
      selecting={selecting}
      highlight={highlight?.pageIndex === index ? highlight.region : null}
      draft={draft?.pageIndex === index ? draft.region : null}
      onRegion={onRegion}
      onFail={onFail}
      onRetry={onRetry}
    />
  );

  return (
    <section ref={root} className="reader comic-reader" data-testid="comic-reader" data-direction={reading} data-layout={layout} data-fit={settings.fit} data-fullscreen={fullscreen || undefined} data-window-full={(windowFull.active && !fullscreen) || undefined} data-immersive={immersive || undefined} data-controls={immersive && controls.hidden ? "hidden" : "shown"} style={{ "--comic-footer-h": `${footerH}px` } as CSSProperties}>
      {props.sourceCard ? <SourceBanner t={t} card={props.sourceCard} testPrefix="comic" onBackToNote={props.onBackToNote} onRepair={props.onRepair} /> : null}
      {!doc.available ? (
        <p className="reader-notice" role="status" data-testid="comic-original-missing">{t("comic.originalMissing")} <button type="button" className="link-button" data-testid="comic-original-repair" onClick={props.onRepair}>{t("reading.sourceRepair")}</button></p>
      ) : null}
      {missingCount > 0 ? <p className="reader-notice" role="status" data-testid="comic-warning">{t("comic.warnPages", { count: missingCount })}</p> : null}
      {selecting ? (
        <p className="reader-notice comic-region-bar" role="status" data-testid="comic-region-bar">
          <span data-testid="comic-region-hint">{draft ? t("comic.regionTagged") : t("comic.regionHint")}</span>
          <button type="button" className="secondary-button" data-testid="comic-region-cancel" onClick={() => { setSelecting(false); setDrawn(null); }}>{draft ? t("comic.regionDone") : t("comic.regionCancel")}</button>
        </p>
      ) : null}

      <div ref={frame} className="comic-frame" data-testid="comic-frame">
        <div
          ref={stage}
          className="comic-stage"
          data-testid="comic-stage"
          data-selecting={selecting || undefined}
          onScroll={strip ? onStripScroll : undefined}
          onClick={(event) => {
            if (strip || selecting) return;
            if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea")) return;
            const box = event.currentTarget.getBoundingClientRect();
            const action = tapAction(event.clientX - box.left, box.width, reading);
            if (action === "next") go(1); else if (action === "prev") go(-1);
          }}
          onContextMenu={(event) => {
            if (total === 0) return;
            event.preventDefault();
            openContextMenu(event.clientX, event.clientY);
          }}
        >
          {total === 0 ? <p className="detail-muted comic-empty" data-testid="comic-empty">{t("comic.empty")}</p> : null}
          {total > 0 && strip && stripBoxes ? (
            <div className="comic-strip" data-testid="comic-strip" style={{ height: stripBoxes.total, width: stripWidth }}>
              {(() => {
                const range = visibleStripRange(stripBoxes.tops, stripBoxes.heights, scrollTop, viewport.height, viewport.height);
                const out: ReactNode[] = [];
                for (let index = range.first; index <= range.last; index += 1) {
                  out.push(<div key={pages[index]!.id} className="comic-strip-slot" style={{ top: stripBoxes.tops[index], height: stripBoxes.heights[index] }}>{pageView(index, { width: stripWidth, height: stripBoxes.heights[index]! })}</div>);
                }
                return out;
              })()}
            </div>
          ) : null}
          {total > 0 && !strip && spread ? (
            <div key={spreadIndex} className="comic-spread" data-testid="comic-spread" data-anim={animation} data-step={step > 0 ? "forward" : "back"} data-reading={reading}>
              {visual.map((index) => pageView(index, boxes[spread.pages.indexOf(index)] ?? { width: 200, height: 300 }))}
            </div>
          ) : null}
        </div>
        {visibleDraft ? (
          <SelectionBubble
            kind="comic"
            label={t("capture.bubble")}
            anchor={regionAnchor ?? { x: (window.innerWidth || 1280) / 2, y: 120 }}
            actions={[
              {
                id: "note",
                testId: "selection-bubble-note",
                label: t("capture.note"),
                icon: <NotebookPen size={14} aria-hidden="true" />,
                accent: true,
                onClick: () => captureActions?.openQuickNote({ tag: buildRegionTag(visibleDraft) }),
              },
              {
                id: "ask",
                testId: "selection-bubble-ask",
                label: t("capture.askAgent"),
                icon: <Sparkles size={14} aria-hidden="true" />,
                onClick: () => captureActions?.askAgentWithTag(buildRegionTag(visibleDraft)),
              },
              ...(props.screenshots ? [{
                id: "screenshot",
                testId: "selection-bubble-screenshot",
                label: t("capture.saveShot"),
                icon: <Camera size={14} aria-hidden="true" />,
                onClick: () => { void takeScreenshot(); },
              }] : []),
              {
                id: "cancel",
                testId: "selection-bubble-cancel",
                label: t("chat.cancel"),
                icon: <X size={14} aria-hidden="true" />,
                onClick: () => { setSelecting(false); setDrawn(null); quoteTags.removeKind("region", doc.resourceId); },
              },
            ]}
          />
        ) : null}
        {menuAt ? (
          <div ref={showOnTopLayer} popover="manual" className="reader-context-menu" role="menu" aria-label={t("comic.menu")} data-testid="comic-context" style={{ left: menuAt.x, top: menuAt.y, right: "auto", bottom: "auto" }} onMouseDown={(event) => event.stopPropagation()} onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}>
            <button type="button" role="menuitem" data-testid="comic-context-note" onClick={() => {
              setMenuAt(null);
              if (visibleDraft) captureActions?.openQuickNote({ tag: buildRegionTag(visibleDraft) });
              else captureActions?.openQuickNote();
            }}>{t("capture.noteKey", { key: quickNoteKey })}</button>
            {captureActions?.voiceEnabled ? (
              <button type="button" role="menuitem" data-testid="comic-context-record" onClick={() => { setMenuAt(null); captureActions.toggleRecording(); }}>
                {captureActions.recordingActive
                  ? t("capture.recordStopKey", { key: captureActions.recordingToggleKey })
                  : t("capture.recordStartKey", { key: captureActions.recordingToggleKey })}
              </button>
            ) : null}
            {props.screenshots ? (
              <button type="button" role="menuitem" data-testid="comic-context-screenshot" onClick={() => { setMenuAt(null); void takeScreenshot(); }}>{t("capture.shotKey", { key: shotKey })}</button>
            ) : null}
          </div>
        ) : null}
        {ended ? (
          <div className="comic-end" role="status" data-testid="comic-end">
            <p>{t("comic.lastPage")}</p>
            <button type="button" className="secondary-button" data-testid="comic-end-back" onClick={props.onBack}>{t("common.back")}</button>
            {props.next && props.onNext ? (
              <button type="button" className="primary-button" data-testid="comic-end-next" title={props.next.title} onClick={props.onNext}>{t("comic.nextVolume")}</button>
            ) : null}
          </div>
        ) : null}
      </div>

      <footer ref={footer} className="comic-footer" data-testid="comic-footer" {...controls.bind}>
        <div className="reader-group comic-pager" role="group" aria-label={t("comic.pager")}>
          {rtl ? nextButton : prevButton}
          <EditableNumber
            testId="comic-position"
            inputTestId="comic-page-input"
            className="reader-position"
            display={position}
            value={first}
            max={Math.max(1, total)}
            disabled={total <= 0}
            label={t("comic.pageEdit", { position })}
            inputLabel={t("comic.pageInput")}
            onGo={(page) => jump(page - 1)}
          />
          {rtl ? prevButton : nextButton}
        </div>
        <input
          type="range"
          className="comic-slider"
          data-testid="comic-slider"
          aria-label={t("comic.pageSlider")}
          min={1}
          max={Math.max(1, total)}
          value={Math.min(pageIndex + 1, Math.max(1, total))}
          dir={rtl ? "rtl" : "ltr"}
          disabled={total <= 1}
          onChange={(event) => jump(Number(event.target.value) - 1)}
        />
        <div className="reader-group comic-view" role="group" aria-label={t("comic.view")}>
          <label className="reader-group">
            <span className="sr-only">{t("comic.fit")}</span>
            <select data-testid="comic-fit" value={settings.fit} onChange={(event) => props.onSettings({ fit: event.target.value as ComicFit })}>
              <option value="page">{t("comic.fitPage")}</option>
              <option value="width">{t("comic.fitWidth")}</option>
              <option value="height">{t("comic.fitHeight")}</option>
              <option value="original">{t("comic.fitOriginal")}</option>
            </select>
          </label>
          <button type="button" className="icon-button" data-testid="comic-zoom-out" aria-label={t("comic.zoomOut")} title={t("comic.zoomOut")} disabled={zoom <= ZOOM_MIN} onClick={() => applyZoom(Math.max(ZOOM_MIN, roundZoom(zoom - ZOOM_STEP)))}><Minus size={16} /></button>
          <button type="button" className="reader-size zoom-value" data-testid="comic-zoom-value" aria-label={t("comic.zoomReset")} title={t("comic.zoomReset")} onClick={() => applyZoom(1)}>{t("comic.zoomValue", { percent: Math.round(zoom * 100) })}</button>
          <button type="button" className="icon-button" data-testid="comic-zoom-in" aria-label={t("comic.zoomIn")} title={t("comic.zoomIn")} disabled={zoom >= ZOOM_MAX} onClick={() => applyZoom(Math.min(ZOOM_MAX, roundZoom(zoom + ZOOM_STEP)))}><Plus size={16} /></button>
        </div>
        <div className="reader-group comic-tools" role="toolbar" aria-label={t("comic.toolbar")} data-testid="comic-toolbar">
          <button type="button" className="icon-button" data-testid="comic-region-tool" aria-pressed={selecting} aria-label={t("comic.regionTool")} title={t("comic.regionTool")} onClick={() => { setSelecting(!selecting); setDrawn(null); }}><Crop size={16} /></button>
          <button type="button" className="icon-button" data-testid="comic-window-fullscreen" aria-pressed={windowFull.active} aria-label={windowFull.active ? t("window.fullscreen.exit") : t("window.fullscreen")} title={windowFull.active ? t("window.fullscreen.exit") : t("window.fullscreen")} onClick={windowFull.toggle}>{windowFull.active ? <Shrink size={16} /> : <Fullscreen size={16} />}</button>
          <button type="button" className="icon-button" data-testid="comic-fullscreen" aria-pressed={fullscreen} aria-label={t("comic.fullscreen")} title={t("comic.fullscreen")} onClick={toggleFullscreen}>{fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
          <button ref={moreAnchor} type="button" className="icon-button" data-testid="comic-more-settings" aria-expanded={more} aria-label={t("comic.settings")} title={t("comic.settings")} onClick={() => setMore((open) => !open)}><MoreHorizontal size={18} /></button>
        </div>
        {more ? (
          <ComicMorePopup
            t={t}
            anchor={moreAnchor}
            layout={layout}
            reading={reading}
            coverAlone={settings.coverAlone}
            autoOn={autoOn}
            autoFlipSeconds={settings.autoFlipSeconds}
            animation={settings.animation}
            onClose={() => setMore(false)}
            onLayout={(next) => props.onSettings({ layout: next })}
            onDirection={(next) => { setDirectionOverride(next); props.onSettings({ direction: next }); }}
            onCoverAlone={(value) => props.onSettings({ coverAlone: value })}
            onToggleAutoFlip={() => { if (!autoOn && settings.autoFlipSeconds <= 0) props.onSettings({ autoFlipSeconds: 5 }); setAutoOn(!autoOn); }}
            onAutoFlipSeconds={(seconds) => props.onSettings({ autoFlipSeconds: seconds })}
            onAnimation={(next) => props.onSettings({ animation: next })}
            onMatch={props.onMatch}
          />
        ) : null}
      </footer>
    </section>
  );
}
