/** One rem in px, for a margin measured in px (the root font is the app's 16px). */
const REM_PX = 16;
/** The narrowest side margin that holds the author line and a caption (14rem). */
export const TEXT_MARGIN_REM = 14;

/** Where a turned (landscape) reel's controls go, given the margin the contained video leaves. */
export interface LandscapeZones {
  /** The caption fits in the left margin, off the picture. */
  textInMargin: boolean;
}

/**
 * Decides, from the left margin of the contained frame (the stage is centred, so the right margin is
 * the same), whether the text sits beside the picture or over its edge. Pure and called from a
 * `$derived`, so it does not log: the decision it feeds is logged where it changes.
 *
 * @param frameLeft - the frame's left offset in px (`containFrame().left`).
 */
export function landscapeZones(frameLeft: number): LandscapeZones {
  return { textInMargin: frameLeft >= TEXT_MARGIN_REM * REM_PX };
}
