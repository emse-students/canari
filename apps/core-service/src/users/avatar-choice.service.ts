import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AvatarService, AVATAR_SUBJECT_ID, type AvatarCandidate } from './avatar.service';
import { AvatarChoiceStore, type AvatarCrop } from './avatar-choice.store';
import { RefusalCode, refusalBody } from '../common/refusal-codes';

/** What `GET /users/me/avatar-choice` says: where the member stands, and whether the choice lapsed. */
export type AvatarChoiceView =
  | { readonly mode: 'auto' }
  | { readonly mode: 'none' }
  | {
      readonly mode: 'photo';
      readonly assetId: string;
      readonly crop: AvatarCrop;
      readonly lapsed: boolean;
    };

/** A parsed `PUT` body: the whole of what the member may say. */
export type AvatarChoiceRequest =
  | { readonly mode: 'none' }
  | { readonly mode: 'photo'; readonly assetId: string; readonly crop: AvatarCrop };

const isPerMille = (n: unknown, min: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= 1000;

/**
 * Reads a `PUT /users/me/avatar-choice` body. Nothing outside the two shapes is accepted, and a
 * square is three per-mille integers - the server never receives an image, so there is no upload
 * to moderate (owner, 2026-12-06).
 *
 * @throws BadRequestException on any other shape
 */
export function parseAvatarChoice(body: unknown): AvatarChoiceRequest {
  const b = (body ?? {}) as { mode?: unknown; assetId?: unknown; crop?: Record<string, unknown> };
  if (b.mode === 'none') return { mode: 'none' };
  if (b.mode === 'photo') {
    const crop = b.crop;
    if (
      typeof b.assetId === 'string' &&
      AVATAR_SUBJECT_ID.test(b.assetId) &&
      crop &&
      isPerMille(crop.x, 0) &&
      isPerMille(crop.y, 0) &&
      isPerMille(crop.s, 1)
    ) {
      return { mode: 'photo', assetId: b.assetId, crop: { x: crop.x, y: crop.y, s: crop.s } };
    }
  }
  throw new BadRequestException('mode must be "none", or "photo" with assetId and crop {x, y, s}');
}

/**
 * The member's own profile-photo choice. EVERY method takes the signed-in member's id and nothing
 * else names a member: there is no way to read or write another member's candidates or choice.
 */
@Injectable()
export class AvatarChoiceService {
  private readonly logger = new Logger(AvatarChoiceService.name);

  constructor(
    private readonly avatars: AvatarService,
    private readonly store: AvatarChoiceStore
  ) {}

  /** Where the member stands. */
  async view(userId: string): Promise<AvatarChoiceView> {
    const choice = await this.store.choiceOf(userId);
    if (!choice) return { mode: 'auto' };
    return choice.mode === 'none' ? { mode: 'none' } : choice;
  }

  /** The photos the gallery offers THIS member. An outage is a 503, never an empty "you have none". */
  async candidates(userId: string): Promise<{ photos: readonly AvatarCandidate[] }> {
    const answer = await this.avatars.listCandidates(userId);
    if (answer.kind === 'list') return { photos: answer.photos };
    if (answer.kind === 'disabled') {
      // An estate with no gallery really has no candidates: the initials are all there is.
      this.logger.log('[AVATAR_CHOICE] no gallery on this estate - no candidates');
      return { photos: [] };
    }
    throw providerUnavailable();
  }

  /** One candidate's picture; 404 when the gallery no longer counts the photo as the member's. */
  async candidateImage(userId: string, assetId: string, size: 'thumbnail' | 'preview') {
    const answer = await this.avatars.fetchCandidateImage(userId, assetId, size);
    if (answer.kind === 'image') return answer;
    if (answer.kind === 'absent') throw photoGone();
    throw providerUnavailable();
  }

  /**
   * Stores the choice. A photo is stored only after the gallery has served that very square for this
   * member just now, so nothing is saved that the avatar route could not draw; "none" needs no gallery.
   */
  async choose(userId: string, request: AvatarChoiceRequest): Promise<AvatarChoiceView> {
    this.logger.debug(`[AVATAR_CHOICE] ${userId.slice(0, 8)} chooses ${request.mode}`);
    if (request.mode === 'none') {
      await this.store.saveNone(userId);
      return { mode: 'none' };
    }
    const probe = await this.avatars.probeSquare(userId, request.assetId, request.crop);
    if (probe === 'gone') {
      this.logger.log(`[AVATAR_CHOICE] ${userId.slice(0, 8)}: refused, not one of their photos`);
      throw photoGone();
    }
    if (probe === 'invalid') {
      this.logger.log(
        `[AVATAR_CHOICE] ${userId.slice(0, 8)}: refused, the square misses their face`
      );
      throw new UnprocessableEntityException(
        refusalBody(RefusalCode.AVATAR_SQUARE_INVALID, 'The square must hold your face')
      );
    }
    if (probe !== 'ok') throw providerUnavailable();
    await this.store.savePhoto(userId, request.assetId, request.crop);
    return { mode: 'photo', assetId: request.assetId, crop: request.crop, lapsed: false };
  }

  /** Back to the automatic pick. */
  async reset(userId: string): Promise<AvatarChoiceView> {
    await this.store.clear(userId);
    return { mode: 'auto' };
  }
}

function photoGone(): HttpException {
  return new NotFoundException(
    refusalBody(RefusalCode.AVATAR_PHOTO_GONE, 'That photo is not one of yours any more')
  );
}

function providerUnavailable(): HttpException {
  return new HttpException(
    refusalBody(RefusalCode.AVATAR_PROVIDER_UNAVAILABLE, 'MiGallery could not answer'),
    HttpStatus.SERVICE_UNAVAILABLE
  );
}
