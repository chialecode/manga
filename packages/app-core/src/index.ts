export { MangaProductApp, type ProductAppOptions } from "./product-app.ts";
export { createAgentStreamCoalescer, type AgentStreamCoalescer, type LiveRunExtras } from "./ops/live-extras.ts";
export type { SpeechStreamSession } from "./providers/speech.ts";
export { AGENT_COMMANDS, AGENT_OPT_IN_COMMANDS, NOTE_CONTENT_COMMANDS, OWNER_COMMANDS } from "./commands/access.ts";
export { PORTABLE_MARKER_FILE, detectPortableRoot, resolveLaunchLayout, persistPointer, defaultPointerPath, channelFolderName, type LaunchRequest } from "./locations.ts";
export {
  OFFLINE_PRIVACY_LOCK_ENV,
  OfflinePrivacyLock,
  createOfflineGuardedFetch,
  isOfflinePrivacyLockEnv,
  isOfflinePrivacyLockError,
  type OfflinePrivacyLockOptions,
} from "./net/offline-lock.ts";
export { TestVault, UnavailableVault, ElectronSafeStorageVault, type CredentialVault } from "./credentials.ts";
export { GrantRegistry } from "./grants.ts";
export { findWorkspaceRoot } from "./shared/utils.ts";
export { exportLibraryPackage, exportLibraryPackageCancellable, importLibraryPackage, recoverOrRollback, previewLibraryPackage, importLibraryPackageResolved } from "./domain/library-package.ts";
export { parseDocument, parseDocumentBytes, parseEpubBytes, parseMobiBytes, parsePdfBytes, parseTextBytes, buildEpubFixture, buildMobiFixture, buildPdfFixture, buildPdfObjectStreamFixture, buildZip, readZip, palmdocDecompress, htmlToText, htmlImageSources, htmlSvgImageHrefs, sniffFormat } from "./domain/formats.ts";
export { decodeTextBuffer, TEXT_ENCODINGS, type TextEncoding, type ResolvedTextEncoding } from "./domain/text.ts";
export { splitTxtChapters, matchTxtHeading, mapLegacyBodyRange, migrateLegacyBodyConsumed } from "./domain/txt-chapters.ts";
export { applyNoteOp, coerceNoteDocument, notePlainText, uniqueBlockIds } from "./domain/note-document.ts";
export { resolveTextLocator, findQuoteMatches } from "./domain/anchors.ts";
export {
  getPreferredWork,
  getVersionTimeOffset,
  logicalUnitOfResource,
  resolveEntryIdentity,
  resolveVirtualMediaTarget,
  resolveWorkFamily,
  setPreferredWork,
  setVersionTimeOffset,
  virtualCoordsForResource,
  workFamilyKey,
  type EntryIdentity,
  type LogicalUnit,
  type ResolveVirtualCandidate,
  type ResolveVirtualResult,
  type VirtualCoords,
  type VirtualMediaTargetInput,
} from "./domain/virtual-entry.ts";
export { deriveShell, reduceHover, initialHover, defaultShell, clampSide, dragLimit, RAIL_WIDTH, TOP_ROW_HEIGHT, MAIN_FLOOR, SIDE_WIDTH } from "./domain/shell-layout.ts";
export type { ShellChrome, ShellViewport, OverlaySide, HoverState } from "./domain/shell-layout.ts";
export { builtinReaderEngine, type ReaderEngine, type ReaderEngineDocument, type ReaderEnginePart, type ReaderEngineTextRun } from "./domain/reader-engine.ts";
export { readShell } from "./reading-service.ts";
export { MediaServices } from "./media/services.ts";
export { ComicService } from "./comic/service.ts";
export { serveMedia, MEDIA_SCHEME } from "./media/index.ts";
export type { PluginChannel, PluginSpawner } from "./plugins/runtime.ts";
export { FIRST_PARTY_KEYS } from "./plugins/trust.ts";
export { AcquisitionSourceRegistry, type AcquisitionSource, type AcquisitionSourceQuery } from "./acquisition/sources/registry.ts";
export { buildWorkSearchCandidates, extractFacets, normalizeSearchText, toTraditionalVariant } from "./acquisition/sources/facets.ts";
export { loadVecExtension } from "./semantic/service.ts";
export { WorkFolders, safeName, type WorkFile, type WorkFolder, type WorkFileKind } from "./work-folders.ts";
export { ScreenshotService, embedPngText, readPngText, pngSize, type ScreenshotView } from "./screenshots.ts";
export { VideoClipService } from "./video-clips.ts";
export { DandanClient, DANDAN_API_ORIGIN, type DandanClientOptions } from "./danmaku/client.ts";
export { dandanSignature, dandanHeaders, type DandanCredentials } from "./danmaku/sign.ts";
export { DanmakuService, cacheTtlMs, CACHE_TTL, REFRESH_MIN_MS } from "./danmaku/service.ts";
export { parseComments, sourceOf } from "./danmaku/parse.ts";
export {
  BUILD_JSON_NAME,
  BUILD_SCHEMA_VERSION,
  BuildInfoSchema,
  VERSION_LINE,
  computeDevVersion,
  computeNextReleaseVersion,
  createBuildInfo,
  formatUtcBuildTimestamp,
  readBuildInfo,
  readBuildInfoIfPresent,
  readGitShortCommit,
  readGitTags,
  resolveBuildVersion,
  writeBuildInfo,
  type BuildInfo,
} from "./version.ts";
export {
  RELEASE_UPDATE_PUBLIC_KEYS,
  UPDATE_SIGNATURE_FORMAT,
  ReleaseInstallerSignatureSchema,
  ReleaseSigningKeyEntrySchema,
  ReleaseSigningKeysManifestSchema,
  assertReleaseInstallerVerified,
  buildBlockMap,
  checkAppUpdateConfig,
  compareReleaseVersions,
  computeBlockMapPlan,
  formatLatestYaml,
  parseBlockMapBytes,
  parseLatestYaml,
  rawPublicKey,
  serializeBlockMapGzip,
  sha512BytesBase64,
  sha512FileBase64,
  signReleaseInstaller,
  updateSigningMessage,
  verifyPublicKeyParity,
  verifyReleaseInstaller,
  type BlockMapData,
  type DifferentialOperation,
  type LatestManifest,
  type PublicKeyParityEntry,
  type ReleaseInstallerSignature,
  type ReleaseSigningKeysManifest,
  type VerifiedUpdateReceipt,
  type VerifyReleaseInstallerResult,
} from "./update/signature.ts";
export {
  DEFAULT_GITHUB_FEED_URL,
  DEFAULT_UPDATE_INITIAL_DELAY_MS,
  DEFAULT_UPDATE_INTERVAL_MS,
  UpdateService,
  type UpdateServiceOptions,
  type UpdateInstallerDownloader,
} from "./update/service.ts";
export {
  DEFAULT_RECORDING_SETTINGS,
  readRecordingSettings,
  writeRecordingSettings,
  type RecordingSettings,
} from "./voice/settings.ts";
export {
  ASR_MODEL_CATALOG,
  AsrModelService,
  type AsrCatalogModel,
  type AsrModelServiceOptions,
} from "./voice/models/index.ts";
export {
  AsrEngine,
  type AsrEngineOptions,
  type ExternalAsrConnectionConfig,
  type LocalAsrRuntimePort,
  type PreAsrDenoiseHook,
} from "./voice/engine/index.ts";
export { PhoneticCorrector } from "./voice/correct/index.ts";
export { DictationPolisher } from "./voice/polish/index.ts";
export {
  DictationHistoryService,
  DictationService,
  LearnFromEditsService,
} from "./voice/dictation/index.ts";
