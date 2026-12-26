/**
 * Temporary Output (`Deliverable`) UI switches. Set a flag to `true` to show that action again.
 * The backing routes, procedures, state, and tests stay in place while a flag is off.
 */
export const DELIVERABLE_UI_FEATURES: {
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

/** Keep archived Outputs listed while the archive control is hidden. */
export function deliverableArchivedFilter(includeArchived: boolean): boolean {
  return DELIVERABLE_UI_FEATURES.archive ? includeArchived : true;
}
