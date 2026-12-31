// Pigeon 的公共小工具：路径、参数解析、和应用通信、读设置、找 codex 命令。
// 所有路径都可以用环境变量改，测试靠这个把读写引到临时目录，不碰真实的 ~/.codex、~/.config/pigeon 和 ~/.pigeon。

export {
  isEntryScript, HOME, homeDir, shSingleQuote, localHostname, isSameHost, bootTimeMs, procStartTimeMs,
  LOCAL, isPeer, LOCAL_NAME, sleep, oneLine, clip, fmtDur, fingerprint, newBand, isBand, BOOL_FLAGS,
  parseArgs, codexBin, codexAppRunning, pidAlive,
} from './common/text.mjs';
export type { ParsedArgs } from './common/text.mjs';

export { port, request, emit } from './common/hub-client.mjs';
export type { HubResponse } from './common/hub-client.mjs';

export {
  settingsFiles, CODEX_DEFAULTS, TIMEOUT_BY_KIND, timeoutMinFor, POST_DEFAULTS, STORAGE_DEFAULTS,
  OUTPUTS_DEFAULTS, SECRETS_MODES, clampKeepDays, storageConfig, outputsConfig, readSettingsFile,
  isPaused, loadSettings, diffObj,
} from './common/settings.mjs';
export type {
  CodexSettings, PostSettings, StorageSettings, OutputSettings, SecretMode, AgentAddition, AgentSettings,
  DeviceSettings, PauseSettings, SnoozeEntry, RemoteDevice, RemoteSettings, RawLead, Lead, DispatchRule,
  RawSettings, SettingsFile, LoadedSettings, SettingsPatchOptions, SettingsPatchResult, RunKind,
} from './common/settings.mjs';

export {
  DATA_MARKER_FILE, MOVED_MARKER_FILE, MOVING_MARKER_FILE, DSH_PATCH_FILE, FORWARD_STUB_TAG,
  legacyDefaultDir, defaultDataDir, displayDefaultDir, ENTRY_SCRIPTS, isForwardingStub,
  writeForwardingStub, PIGEON_ENTRIES, isPigeonBackupFile, isPigeonLockOrTemp, isIgnorableDataDirEntry,
  legacyDirState, defaultDirOccupied, usesLegacyDefault, activeDefaultDir, DataDirUnavailableError,
  volumeOfPath, checkVolumeMounted, volumeUnmountedMessage, resolveRealPrefix, hasDataMarker,
  writeDataMarker, isLegacyDefaultDataDir, readMovedMarker, writeMovedMarker, removeMovedMarker,
  followMovedDir, validateStorageDir, expandHome, entryDir, movingMarkerFile, dataDirState, pigeonDir,
  ensureDataDir, tmpDir, codexHome, journalFile, loftsFile, runsDir, outputsDir, runningDir, sameDirPath,
} from './common/data-paths.mjs';
export type {
  LegacyDirState, Volume, VolumeCheck, StorageDirOptions, StorageDirError, StorageDirResult, DataDirState,
} from './common/data-paths.mjs';

export { writeJsonAtomic, replaceTextFile, readJson, readJsonStrict, backupBad } from './common/json-files.mjs';
export type { JsonReadResult } from './common/json-files.mjs';

export {
  warnMigrateOnce, setSelfMoveBypass, getSelfMoveBypass, StorageMovingError, readMovingMarker,
  safeMovingLogPath, removeMovingMarkerIfToken, readMovingLog, collectManifestFiles, pruneEmptyDirs,
  cleanDeadLocksInDir, setDefaultMigrateConfigHook, recoverInterruptedMoveSync, waitIfStorageMoving,
  waitIfStorageMovingSync, LockBusy, withLock, withLockSync, patchSettings,
} from './common/move-lock.mjs';
export type {
  SelfMoveBypass, MovePhase, MoveMarker, MovingMarker, MoveLog, MoveLogEntry, MoveManifest, MoveConflict,
  ConfigMigration, ConfigMigrationResult, DefaultMigrateConfigHook, RecoveryOptions, MoveWaitOptions,
  RecoveryResult, LockOwner, LockOptions,
} from './common/move-lock.mjs';

export {
  normalizeAgentName, disabledAgent, claudeSenderAvailable, leadsFromSettings, isLeadAgent,
  dispatchPermission, isRelayFrom, sender, delegationContext,
} from './common/identity.mjs';
export type {
  Sender, SenderIdentity, DispatchContext, DispatchPermission, ClaudePlaceStatus, Delegation,
} from './common/identity.mjs';

export { receiverEnv, pigeonPathOverrides, watcherEnv, childAgentEnv } from './common/receiver-env.mjs';
