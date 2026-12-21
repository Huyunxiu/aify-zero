export {
  downloadAndVerifyArchive,
  type DownloadArchiveOptions,
} from "./downloader";
export {
  checkGitHubReleases,
  resolveUpdateApiUrl,
  type CheckGitHubReleasesOptions,
  type ResolvedUpdateRelease,
} from "./github-releases";
export {
  startLoopbackHandoff,
  type LoopbackHandoff,
  type StartLoopbackHandoffOptions,
} from "./loopback-handoff";
export {
  DesktopUpdateManager,
  type AutoUpdaterAdapter,
  type DesktopUpdateManagerOptions,
} from "./manager";
export {
  defaultUpdatePreferences,
  readUpdatePreferences,
  UPDATE_PREFERENCES_FILENAME,
  writeUpdatePreferences,
} from "./preferences";
export {
  compareSemVer,
  defaultChannelForVersion,
  isNewerVersion,
  isPrereleaseVersion,
  parseSemVer,
  type ParsedSemVer,
} from "./semver";
