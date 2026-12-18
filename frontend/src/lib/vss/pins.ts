/** What a release knows of a scheme before it asks anybody: see `VssReferents.check_pin`. */
export interface SchemePin {
  /** The hash of its first entry. */
  genesis: string;
  /** A point of its chain at the date of the release: its length, and the hash of its last entry. */
  length: number;
  hash: string;
}

/**
 * The schemes open to REAL reports, by dispositif id. A pin is compared with the root referent's own
 * screen before it is written here, never copied from the server (docs/wiki/protocols/vss-dossiers.md,
 * "The referent chain"). Empty while only demonstrations exist: a scheme with no pin takes a report only when its
 * first entry says demonstration.
 */
export const SCHEME_PINS: Readonly<Record<string, SchemePin>> = {};
