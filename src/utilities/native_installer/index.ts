export {
  checkInstall,
  cleanupOldVersions,
  getNativeInstallPaths,
  installLatest,
  installVersionBinary,
  lockCurrentVersion,
  type NativeInstallPaths,
  RETAINED_VERSION_COUNT,
  removeInstalledSymlink,
  type SetupMessage,
} from './installer.js'
export {
  acquirePidUpgradeLock,
  isMatchingOwnerProcess,
  isProcessRunning,
  readVersionLock,
  setProcessInspectorForTesting,
  type VersionLockContent,
} from './pid_lock.js'
