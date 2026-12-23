/**
 * Terminal setup barrel re-exporting configuration backup/restore and
 * Shift+Enter auto-configuration utilities.
 */

export {
  backupConfigFile,
  getDefaultTerminalConfigPath,
  restoreLatestBackup,
  type SupportedTerminalConfigTarget,
} from './backup.js'
export {
  configureTerminalShiftEnter,
  type ConfigureTerminalShiftEnterOptions,
  type ConfigureTerminalShiftEnterResult,
  type DetectedTerminalApp,
  detectTerminalApp,
  runTerminalSetup,
} from './configure.js'
