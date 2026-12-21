/**
 * Temporary Artifact UI switches. Set a flag to `true` to show that action again.
 * The backing routes, procedures, state, and tests stay in place while a flag is off.
 */
export const ARTIFACT_UI_FEATURES: {
  readonly archive: boolean;
  readonly fullscreenPage: boolean;
  readonly restoreToWorkspace: boolean;
  readonly revisionPills: boolean;
} = {
  archive: false,
  fullscreenPage: false,
  restoreToWorkspace: false,
  revisionPills: false,
};

/** Keep archived Artifacts listed while the archive control is hidden. */
export function artifactArchivedFilter(includeArchived: boolean): boolean {
  return ARTIFACT_UI_FEATURES.archive ? includeArchived : true;
}
