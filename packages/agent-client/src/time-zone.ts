/** The host time zone, or UTC when the host cannot name one. */
export const hostTimeZone = (): string =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Whether a string is a usable IANA time zone. */
export const isTimeZone = (value: string): boolean => {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/**
 * The time zone in force: the configured one when it is set, the host when it is
 * not.
 *
 * Session assembly, the default of a calendar rule, and the read-only state all
 * use this rule, so they cannot disagree about the zone.
 * @param preferred - The configured zone; an empty value means none is set.
 * @returns A usable IANA time zone.
 */
export const timeZoneOrHost = (preferred: string | null | undefined): string =>
  preferred ?? hostTimeZone();
