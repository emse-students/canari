import { m } from '$lib/paraglide/messages';
import { looksLikeVideo, type MediaService } from '$lib/media';
import { preparedAtPick } from './preparedAtPick';
import { readVideoMetadata } from '$lib/reels/videoDuration';
import { showToast } from '$lib/stores/toast.svelte';
import {
  AUDIO_BITRATE,
  VIDEO_BUDGET_SHARE,
  VIDEO_MIN_BITRATE,
  planVideoEncoding,
} from './videoEncodingPlan';

/**
 * The longest video, in seconds, that could EVER fit under `maxBytes`: the point where
 * `budgetedVideoBitrate` falls to {@link VIDEO_MIN_BITRATE} with NO audio cost at all (the cheapest
 * output the encoder can make: a silent video), about 31.4 min at 100 MiB. The pick check must
 * never refuse what the encoder would accept, and the pick cannot know the source's audio, so it
 * takes the LOWEST audio cost and refuses only what the encoder surely refuses. Between this limit
 * and what the audio costs (128 kb/s encoded, more when copied: about 23.8 min with encoded audio)
 * the encoder's own `too-long` stays the authority, told after the file is read.
 */
export function maxVideoSeconds(maxBytes: number): number {
  return (maxBytes * 8 * VIDEO_BUDGET_SHARE) / VIDEO_MIN_BITRATE;
}

/** {@link maxVideoSeconds} in whole minutes, rounded DOWN: the number the member is told. */
export function maxVideoMinutes(maxBytes: number): number {
  return Math.floor(maxVideoSeconds(maxBytes) / 60);
}

/**
 * The short side the encoder will most likely give a picked video, when the budget forces it below
 * what the video would otherwise get - or `null` when it keeps its full resolution (or cannot be
 * planned: the encoder's own refusal stays the authority). The source's audio is unknown at pick,
 * so the encoded cost is assumed.
 */
export function reducedResolutionFor(
  facts: { width: number | null; height: number | null; durationSeconds: number },
  maxBytes: number
): number | null {
  if (facts.width === null || facts.height === null) return null;
  const plan = planVideoEncoding(
    {
      displayWidth: facts.width,
      displayHeight: facts.height,
      durationSeconds: facts.durationSeconds,
      audioBitrate: AUDIO_BITRATE,
    },
    maxBytes
  );
  if (typeof plan === 'string' || !plan.reduced) return null;
  return Math.min(plan.width, plan.height);
}

/**
 * What a TRIMMED clip of `durationSeconds` would come to, asked by the trim sheet on every handle
 * move: `tooLong` when even the lowest bitrate cannot fit it under the ceiling (the same arithmetic
 * as the pick refusal, {@link maxVideoSeconds}), else the short side it would be reduced to, or
 * `null` when it keeps its full resolution - a clip that fits no longer warns.
 */
export function trimQualityFor(
  facts: { width: number | null; height: number | null; durationSeconds: number },
  maxBytes: number
): { tooLong: boolean; reducedShortSide: number | null } {
  if (facts.durationSeconds > maxVideoSeconds(maxBytes)) {
    return { tooLong: true, reducedShortSide: null };
  }
  return { tooLong: false, reducedShortSide: reducedResolutionFor(facts, maxBytes) };
}

/**
 * ONE lower-quality toast for a whole pick: tells the member the LOWEST resolution among the planned
 * outcomes that were `reduced` (below what the profile or the source would give), and stays silent
 * when none was. Shared by the web pick (`withoutOverLongVideos`) and any native pick that plans an
 * encode at pick time, so the warning is worded in one place.
 *
 * @param outcomes One entry per picked video: `shortSide` is the planned output's short side in
 *                 pixels, `reduced` is `VideoEncodingPlan.reduced`, `file` the video itself.
 * @param onTrim When given, the toast offers "Trim" and it is called with the reduced video that
 *               would gain the most (the one with the lowest planned resolution), when the outcome
 *               names its file.
 */
export function warnLowerQuality(
  outcomes: ReadonlyArray<{ shortSide: number; reduced: boolean; file?: File }>,
  onTrim?: (file: File) => void
): void {
  const reduced = outcomes.filter((o) => o.reduced);
  if (reduced.length === 0) return;
  const lowest = Math.min(...reduced.map((o) => o.shortSide));
  const worst = reduced.find((o) => o.shortSide === lowest)?.file;
  console.info(
    `[VIDEO-LIMIT] ${reduced.length} video(s) reduced, lowest ${lowest}p: member warned`
  );
  const message = m.video_pick_lower_quality({ resolution: lowest });
  if (!onTrim || !worst) {
    showToast(message, 'info');
    return;
  }
  showToast(message, 'info', {
    action: {
      label: m.video_trim_action(),
      run: () => {
        console.debug(`[VIDEO-LIMIT] trim offered from the warning: ${worst.name}`);
        onTrim(worst);
      },
    },
  });
}

/**
 * Whether a picked file can be a video by its LABEL alone (`video/*`, none, or a generic one that
 * `looksLikeVideo` sniffs): a picture, a PDF or a voice note never is, so a pick of those needs no
 * check and no await.
 */
export function mayBeVideo(file: File): boolean {
  return (
    file.type.startsWith('video/') || file.type === '' || file.type === 'application/octet-stream'
  );
}

/**
 * THE DURATION LIMIT AT PICK TIME (owner, 2026-12-13: a duration limit, never a weight limit - a 1 GB
 * or 4 GB file is fine while it is short enough). Shared by the post composer and the editor: each
 * video's length is read from its METADATA only (`readVideoMetadata`, a video element's
 * `loadedmetadata`: the file is never read whole) and one that cannot fit the ceiling at the
 * encoder's bitrate floor is refused at once, with the limit computed from the live ceiling.
 * A file with no readable duration is let through: the encoder refuses it by its own arithmetic.
 *
 * @returns the files to keep, in order; each refusal is told with a toast.
 */
export async function withoutOverLongVideos(
  files: File[],
  media: Pick<MediaService, 'uploadLimits'>,
  onTrim?: (file: File) => void
): Promise<File[]> {
  const candidates = files.filter(mayBeVideo);
  if (candidates.length === 0) return files;
  console.debug(`[VIDEO-LIMIT] checking ${candidates.length} picked file(s)`);
  const limits = await media.uploadLimits();
  if (!limits) {
    console.warn(
      '[VIDEO-LIMIT] no upload ceiling (/media/limits gave none): the duration is not checked at pick, the server stays the judge'
    );
    return files;
  }
  const limitSeconds = maxVideoSeconds(limits.maxPlaintextBytes);
  const kept: File[] = [];
  const outcomes: { shortSide: number; reduced: boolean; file: File }[] = [];
  for (const file of files) {
    if (!candidates.includes(file) || !(await looksLikeVideo(file))) {
      kept.push(file);
      continue;
    }
    if (preparedAtPick(file, limits.maxPlaintextBytes)) {
      // Encoded at pick time by the native picker, which already told the member (once).
      console.debug(`[VIDEO-LIMIT] ${file.name}: prepared at pick, not planned again`);
      kept.push(file);
      continue;
    }
    const { durationMs, width, height } = await readVideoMetadata(file);
    if (durationMs === null) {
      console.warn(`[VIDEO-LIMIT] ${file.name}: duration unreadable, left to the encoder to judge`);
    }
    if (durationMs !== null && durationMs / 1000 > limitSeconds) {
      console.info(
        `[VIDEO-LIMIT] ${file.name} lasts ${Math.round(durationMs / 1000)} s, over ${Math.floor(limitSeconds)} s: refused at pick`
      );
      showToast(
        m.video_pick_too_long({ minutes: maxVideoMinutes(limits.maxPlaintextBytes) }),
        'error'
      );
      continue;
    }
    if (durationMs !== null) {
      const reduced = reducedResolutionFor(
        { width, height, durationSeconds: durationMs / 1000 },
        limits.maxPlaintextBytes
      );
      if (reduced !== null) outcomes.push({ shortSide: reduced, reduced: true, file });
    }
    kept.push(file);
  }
  warnLowerQuality(outcomes, onTrim);
  return kept;
}

/**
 * The pick-time vetting EVERY composer runs on what a member picked (posts, post editor, conversation):
 * a pick with no possible video passes untouched and without an await, anything else goes through
 * {@link withoutOverLongVideos} (duration refusal, ONE lower-quality toast, nothing planned twice for a
 * file the native picker already encoded).
 */
export async function vetPickedFiles(
  files: File[],
  media: Pick<MediaService, 'uploadLimits'>,
  onTrim?: (file: File) => void
): Promise<File[]> {
  return files.some(mayBeVideo) ? withoutOverLongVideos(files, media, onTrim) : files;
}
