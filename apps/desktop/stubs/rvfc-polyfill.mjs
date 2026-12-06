// Electron 45 (Chromium 156) provides HTMLVideoElement.prototype.requestVideoFrameCallback natively.
// jassub imports `rvfc-polyfill` (GPL-3.0) unconditionally, so this empty stand-in keeps that dead polyfill out of our renderer bundles.
export {};
