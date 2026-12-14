/** One rem in px, for a margin measured in px (the root font is the app's 16px). */
const REM_PX = 16;
/** The narrowest side margin that holds the author line and a caption (14rem). */
export const TEXT_MARGIN_REM = 14;
/** The narrowest side margin that holds the action column (7rem). */
export const ACTIONS_MARGIN_REM = 7;

/** Where a turned (landscape) reel's controls go, given the margin the contained video leaves. */
export interface LandscapeZones {
  /** The caption fits in the left margin, off the picture. */
  textInMargin: boolean;
  /** The action column fits in the right margin, off the picture. */
  actionsInMargin: boolean;
}

/**
 * Decides, from the left margin of the contained frame (the stage is centred, so the right margin is
 * the same), whether the text and the actions sit beside the picture or over its edge.
 *
 * @param frameLeft - the frame's left offset in px (`containFrame().left`).
 */
export function landscapeZones(frameLeft: number): LandscapeZones {
  const caption = frameLeft >= TEXT_MARGIN_REM * REM_PX;
  const actions = frameLeft >= ACTIONS_MARGIN_REM * REM_PX;
  console.debug(
    `[reel-landscape] margin ${Math.round(frameLeft)}px caption-in-margin=${caption} actions-in-margin=${actions}`
  );
  return { textInMargin: caption, actionsInMargin: actions };
}
