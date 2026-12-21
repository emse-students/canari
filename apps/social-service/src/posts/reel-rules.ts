import { BadRequestException } from '@nestjs/common';
import {
  REEL_MAX_ASPECT_RATIO,
  REEL_MAX_DURATION_MS,
  REEL_VERTICAL_MAX_DURATION_MS,
  isReelVideo,
} from './reel.constants';
import { postAreaRefusal } from '../common/post-refusal-codes';

/** What the create request says about a post's KIND, as `CreatePostDto` carries it. */
interface KindedCreateBody {
  kind?: string;
  durationMs?: number | null;
  markdown?: string;
  media?: Array<{ type?: string; mimeType?: string; width?: number; height?: number }>;
  images?: unknown[];
  polls?: unknown[];
  forms?: unknown;
  attachedFormId?: string | null;
  linkedCalendarEventId?: string | null;
  scheduledAt?: string | null;
}

const present = (value: unknown): boolean =>
  Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== '';

/**
 * The shape a create request must have, decided before anything is stored or claimed.
 *
 * Every refusal is a `400`: a status is an ANSWER about the request, never retried. What the server
 * can and cannot know about a reel is on docs/wiki/services/reels.md - in short it enforces the rule
 * (`isReelVideo`, owner 2026-11-14: VERTICAL or SHORT) on the DECLARED duration and the DECLARED
 * frame - the very `width`/`height` stored on the media - and the structure, and cannot look inside
 * the ciphertext, so it neither verifies the duration, the frame nor the codec. A client older than
 * the rule declares only vertical reels of 90 s or less, which the rule still accepts.
 *
 * A post that is not a reel keeps the text-or-media rule the DTO states (`PostBodyOrMediaConstraint`)
 * and may not carry a `durationMs`: the two fields are one fact.
 *
 * @throws BadRequestException naming what to change.
 */
export function assertCreateKindShape(body: KindedCreateBody): void {
  const isReel = body.kind === 'reel';

  if (!isReel) {
    if (present(body.durationMs)) {
      throw new BadRequestException(postAreaRefusal('REEL_FIELD_ON_NON_REEL'));
    }
    return;
  }

  const duration = body.durationMs;
  if (
    typeof duration !== 'number' ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    duration > REEL_VERTICAL_MAX_DURATION_MS
  ) {
    throw new BadRequestException(
      postAreaRefusal(
        'REEL_DURATION_INVALID',
        `a reel needs an integer durationMs between 1 and ${REEL_VERTICAL_MAX_DURATION_MS}`
      )
    );
  }

  const media = Array.isArray(body.media) ? body.media : [];
  if (media.length !== 1 || present(body.images)) {
    throw new BadRequestException(postAreaRefusal('REEL_MEDIA_COUNT_INVALID'));
  }
  const [video] = media;
  if (video.type !== 'video' || !(video.mimeType ?? '').toLowerCase().startsWith('video/')) {
    throw new BadRequestException(postAreaRefusal('REEL_MEDIA_NOT_VIDEO'));
  }
  // THE RULE (owner, 2026-11-14): a reel is a VERTICAL video, or a SHORT one whatever its frame. The
  // dimensions are the prepared file's, rotation baked in, as the client declared them and as the
  // media stores them - the same kind of declaration as the duration.
  if (!isReelVideo(duration, video.width, video.height)) {
    throw new BadRequestException(
      postAreaRefusal(
        'REEL_VIDEO_SHAPE_INVALID',
        `a reel's video is vertical (width / height at most ${REEL_MAX_ASPECT_RATIO}, 4:5, declared) or at most ${REEL_MAX_DURATION_MS} ms long`
      )
    );
  }

  for (const [field, value] of [
    ['polls', body.polls],
    ['forms', body.forms],
    ['attachedFormId', body.attachedFormId],
    ['linkedCalendarEventId', body.linkedCalendarEventId],
    ['scheduledAt', body.scheduledAt],
  ] as const) {
    if (present(value)) {
      throw new BadRequestException(
        postAreaRefusal('REEL_FIELD_NOT_ALLOWED', `a reel cannot carry ${field}`)
      );
    }
  }
}

/** The fields an edit may name, as `UpdatePostDto` carries them. */
interface KindedUpdateBody {
  media?: unknown[];
  images?: unknown[];
  polls?: unknown[];
  attachedFormId?: string | null;
  linkedCalendarEventId?: string | null;
  scheduledAt?: string | null;
}

/**
 * A reel's caption is the only thing an edit may change: the video, its duration and its expiry are
 * fixed at publication. Naming any other field is a `400` rather than a silent drop, so an editor
 * that believes it changed the video is told it did not.
 *
 * A field present with an EMPTY value (`polls: []`, `attachedFormId: null`) is the editor saying
 * "none", which is what a reel already has - accepted.
 */
export function assertReelEditShape(body: KindedUpdateBody): void {
  for (const [field, value] of [
    ['media', body.media],
    ['images', body.images],
    ['polls', body.polls],
    ['attachedFormId', body.attachedFormId],
    ['linkedCalendarEventId', body.linkedCalendarEventId],
    ['scheduledAt', body.scheduledAt],
  ] as const) {
    if (present(value)) {
      throw new BadRequestException(
        postAreaRefusal(
          'REEL_EDIT_CAPTION_ONLY',
          `a reel's caption is the only thing that can be edited (got ${field})`
        )
      );
    }
  }
}
