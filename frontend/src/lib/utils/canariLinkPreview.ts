import {
  getAssociation,
  getAssociationBySlug,
  getCalendarEventById,
  associationLogoSrc,
} from '$lib/associations/api';
import { getSpace } from '$lib/bookings/api';
import { listOpenLives } from '$lib/live/api';
import {
  fetchMinesweeperProfile,
  fetchMinesweeperReplay,
  formatDurationMs,
} from '$lib/minesweeper/api';
import { intlLocale } from '$lib/utils/intlLocale';
import { type LinkIconKey } from '$lib/utils/canariLinkRoutes';
import {
  FormNotFoundError,
  getForm,
  getPublicForm,
  PublicFormUnavailableError,
  type Form,
  type PublicForm,
} from '$lib/forms/api';
import { formatAmount } from '$lib/forms/fillAnswers';
import { formWindowState, isClosedForm } from '$lib/forms/formWindow';
import { formatFormOpensAt } from '$lib/posts/postComposerDraft';
import { refusalStatus } from '$lib/utils/apiRefusal';
import { avatarUrl } from '$lib/utils/avatarUrl';
import { publicMediaSrc } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { getPost, isReel } from '$lib/posts/api';
import { getGroupInvitePreview } from '$lib/mls/groupInvites';
import { fragmentOf, inviteCardName, readInviteNameFragment } from '$lib/mls/groupInviteName';
import { readCommunityInviteFragment } from '$lib/utils/chat/communityInviteName';
import { pathWithoutFragment } from '$lib/utils/logSanitize';
import { channelService } from '$lib/services/ChannelService';
import { markdownToPlainText, truncateForMeta } from '$lib/seo/text';
import { m } from '$lib/paraglide/messages';
import {
  CANARI_BADGE_LABEL,
  parseCanariLinkTarget,
  postAuthorDisplayName,
  postPreviewTitle,
  type CanariLinkPreview,
  type CanariLinkTarget,
} from '$lib/utils/canariLinkPreviewFormat';
import {
  formatProfileDisplayName,
  getUserDisplayNameSync,
  resolveUserDisplayName,
} from '$lib/utils/users/displayName';
import { fetchUserProfile, UserProfileFetchError } from '$lib/stores/user';

export type { CanariLinkPreview, CanariLinkTarget } from '$lib/utils/canariLinkPreviewFormat';
export {
  parseCanariLinkTarget,
  postAuthorDisplayName,
  postPreviewTitle,
} from '$lib/utils/canariLinkPreviewFormat';

const previewCache = new Map<string, CanariLinkPreview>();
const PREVIEW_CACHE_MAX = 80;

function cachePreview(href: string, preview: CanariLinkPreview): CanariLinkPreview {
  if (previewCache.size >= PREVIEW_CACHE_MAX) {
    const first = previewCache.keys().next().value;
    if (first) previewCache.delete(first);
  }
  previewCache.set(href, preview);
  return preview;
}

async function fetchPostPreview(postId: string): Promise<CanariLinkPreview> {
  const post = await getPost(postId);
  return {
    kind: 'post',
    categoryLabel: m.link_label_post(),
    title: postPreviewTitle(post),
    subtitle: postAuthorDisplayName(post),
    // The small thumbnail stays the association logo (or brand mark for a personal post) -
    // the post's own photo, when it has one, is a separate full-width banner (see `postImage`),
    // never a stand-in for the logo slot.
    imageUrl: post.association?.logoUrl ? associationLogoSrc(post.association.logoUrl) : null,
    postImage: post.media?.find((item) => item.type === 'image') ?? null,
    reelPost: isReel(post) ? post : null,
  };
}

/**
 * The one line saying whether a form takes answers now: closed (by a manager, or its end date
 * passed), not open yet, full, or open. An end still to come is a scheduled close, not a closed
 * form (`isClosedForm`). `now` is a parameter so a test never asserts a wall clock.
 */
export function formStateLabel(
  form: Pick<Form, 'closedAt' | 'opensAt' | 'windowState'> & { formFull?: boolean },
  now: number = Date.now()
): string {
  if (isClosedForm(form, now)) return m.link_preview_form_closed();
  if (form.opensAt && formWindowState(form, now) === 'not-yet') {
    return m.link_preview_form_opens_on({ date: formatFormOpensAt(form.opensAt) });
  }
  if (form.formFull) return m.link_preview_form_full();
  return m.link_preview_form_open();
}

/**
 * Whether `err` is the server ANSWERING that this viewer cannot read the target (a 4xx, or the
 * typed not-found of the form readers), as opposed to nobody answering. An answer is final and
 * cached; a transport failure is retried by the next card.
 */
function isUnreadableAnswer(err: unknown): boolean {
  if (err instanceof FormNotFoundError) return true;
  if (err instanceof PublicFormUnavailableError) return err.notFound;
  const status = refusalStatus(err);
  return status !== null && status >= 400 && status < 500;
}

/**
 * A form's card: its title, its banner (else the association's logo), and the association's name
 * with the form's state. Read with the viewer's session first; a form that session cannot read
 * (a guest link opened while signed in as a non-member, a 403/404) falls to the guest read, whose
 * answer is the same form as the page `/f/<id>` itself shows.
 */
async function fetchFormPreview(formId: string): Promise<CanariLinkPreview> {
  let form: Form | PublicForm;
  try {
    form = await getForm(formId);
  } catch (err) {
    if (!isUnreadableAnswer(err)) throw err;
    Log.d('LINK_PREVIEW', `form ${formId}: member read refused, trying the guest read`);
    form = await getPublicForm(formId);
  }
  const associationId = 'associationId' in form ? form.associationId : undefined;
  const associationName = 'associationName' in form ? form.associationName : null;
  const state = formStateLabel(form);

  let imageUrl = associationLogoSrc(form.imageUrl);
  if (!imageUrl && associationId) {
    try {
      imageUrl = associationLogoSrc((await getAssociation(associationId)).logoUrl);
    } catch (err) {
      // The logo is garnish: the card is complete without it.
      Log.d('LINK_PREVIEW', `form ${formId}: association logo not read: ${String(err)}`);
    }
  }

  const description = form.description?.trim()
    ? truncateForMeta(markdownToPlainText(form.description), 90)
    : undefined;
  const price = form.basePrice > 0 ? formatAmount(form.basePrice, form.currency) : undefined;
  const stateLine = associationName
    ? m.link_preview_form_by({ state, association: associationName })
    : state;

  return {
    kind: 'form',
    categoryLabel: m.link_label_form(),
    title: form.title?.trim() || m.link_label_form(),
    subtitle: [stateLine, description ?? price].filter(Boolean).join(' - '),
    imageUrl,
  };
}

async function fetchAssociationPreview(slug: string): Promise<CanariLinkPreview> {
  const asso = await getAssociationBySlug(slug);
  const subtitle = asso.description?.trim()
    ? truncateForMeta(asso.description, 90)
    : asso.memberCount != null
      ? `${asso.memberCount} membre${asso.memberCount > 1 ? 's' : ''}`
      : undefined;

  return {
    kind: 'association',
    categoryLabel: m.link_label_association(),
    title: asso.name,
    subtitle,
    imageUrl: associationLogoSrc(asso.logoUrl),
  };
}

async function fetchProfilePreview(userId: string): Promise<CanariLinkPreview> {
  const resolved = await resolveUserDisplayName(userId).catch((err: unknown) => {
    Log.d('LINK_PREVIEW', `profile ${userId}: name not resolved: ${String(err)}`);
    return null;
  });
  return {
    kind: 'profile',
    categoryLabel: m.link_label_profile(),
    title: resolved || getUserDisplayNameSync(userId, userId),
    subtitle: m.link_preview_profile_member(),
    imageUrl: avatarUrl(userId),
  };
}

/**
 * The card of a community invite link. Its name is the link's fragment when the sharer's device wrote
 * one (sealed names, slice E2b); a link with none reads the server's preview - the LEGACY branch,
 * logged with its shape, never the name, which goes with the floor that carries the named form
 * (docs/wiki/legacy-compatibility.md).
 */
async function fetchCommunityInvitePreview(
  token: string,
  href: string
): Promise<CanariLinkPreview> {
  const preview = await channelService.getInvitePreview(token);
  const fragmentName = readCommunityInviteFragment(fragmentOf(href)).name;
  if (fragmentName === null) {
    console.info(
      `[LEGACY] a community invite card has no name in its link, the server named it: ${preview.workspaceName?.trim() ? 'yes' : 'no'}`
    );
  }
  const communityName = fragmentName || preview.workspaceName?.trim() || m.link_label_community();
  return {
    kind: 'route',
    categoryLabel: m.link_label_community_invite(),
    title: communityName,
    subtitle: preview.valid ? m.link_preview_join_community() : m.link_preview_invite_invalid(),
    imageUrl: preview.imageMediaId ? publicMediaSrc(preview.imageMediaId) : null,
    // The invite preview response carries no workspace id (name, slug, image id only), so the hue
    // is seeded with the token and may differ from `GroupAvatar`'s community colour.
    placeholder: { seed: token, name: communityName },
  };
}

/**
 * The card of a group invite link. Its name is the link's fragment, written by the sharer's device
 * (sealed names, step 3); the server names no group (slice C), so a link with none names no group.
 */
async function fetchGroupInvitePreview(token: string, href: string): Promise<CanariLinkPreview> {
  const preview = await getGroupInvitePreview(token);
  const name = inviteCardName(readInviteNameFragment(fragmentOf(href)));
  return {
    kind: 'route',
    categoryLabel: m.link_label_group_invite(),
    title: name ?? m.link_label_chat(),
    subtitle: preview.valid ? m.link_preview_join_conversation() : m.link_preview_invite_invalid(),
  };
}

/**
 * The card of an entity the reader cannot read - or that does not exist, the two being one answer.
 * It names the PAGE (its section and its icon), never the entity, so a refused id and an unknown id
 * draw the same card and the card says nothing a stranger could not already read from the address.
 */
function pageCard(label: string, icon: LinkIconKey): CanariLinkPreview {
  return {
    kind: 'route',
    categoryLabel: CANARI_BADGE_LABEL,
    title: label,
    subtitle: m.link_preview_unavailable(),
    icon,
  };
}

/** Thrown by a reader that found nothing the viewer may see: the same answer as a server refusal. */
class UnreadableTargetError extends Error {}

/** The one-line date of an event card, in the reader's language. */
function eventWhen(startsAt: string): string {
  return new Date(startsAt).toLocaleString(intlLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function fetchEventPreview(eventId: string): Promise<CanariLinkPreview> {
  const ev = await getCalendarEventById(eventId);
  // A neutral event reaches a reader with no association name (the server masks it): none is shown.
  const subtitle = [eventWhen(ev.startsAt), ev.associationName?.trim()].filter(Boolean).join(' · ');
  return {
    kind: 'event',
    categoryLabel: m.link_label_event(),
    title: ev.title,
    subtitle,
    icon: 'calendar',
    imageUrl: associationLogoSrc(ev.associationLogoUrl),
  };
}

/** Whether a profile carries a name the viewer may be shown (the unknown-user label is not one). */
function profileNamed(profile: {
  firstName?: string | null;
  lastName?: string | null;
  displayName?: string | null;
}): boolean {
  return Boolean(
    profile.firstName?.trim() || profile.lastName?.trim() || profile.displayName?.trim()
  );
}

/** A player's minesweeper page: their name (read with the viewer's rights) and their photo. */
async function fetchGamePlayerPreview(userId: string): Promise<CanariLinkPreview> {
  // Read through the typed profile read, NOT the name resolver: that one turns a transport failure
  // into null, and a bad network would then pass for "this player is unreadable" and be cached.
  let name: string;
  try {
    const profile = await fetchUserProfile(userId);
    name = profileNamed(profile) ? formatProfileDisplayName(profile) : '';
  } catch (err) {
    // An answer (absent, deleted, refused) is the page card; anything else is not an answer and
    // reaches the caller as it is, so it is retried at the next near-view instead of cached.
    if (err instanceof UserProfileFetchError && err.status >= 400 && err.status < 500) {
      Log.d('LINK_PREVIEW', `player ${userId}: profile answered ${err.status}`);
      throw new UnreadableTargetError('player not readable');
    }
    Log.d('LINK_PREVIEW', `player ${userId}: profile not reached: ${String(err)}`);
    throw err;
  }
  // A profile that carries no name is the same answer as a refused one: never "unknown user".
  if (!name) throw new UnreadableTargetError('player carries no name');
  return {
    kind: 'game',
    categoryLabel: m.minesweeper_title(),
    title: name,
    subtitle: m.minesweeper_ach_profile_title(),
    icon: 'gamepad',
    imageUrl: avatarUrl(userId),
  };
}

/** One game (a replay or its rhythm profile): both are a global admin's read, a member gets the page card. */
async function fetchGameScorePreview(
  scoreId: string,
  view: 'replay' | 'profile'
): Promise<CanariLinkPreview> {
  const game =
    view === 'replay'
      ? await fetchMinesweeperReplay(scoreId)
      : await fetchMinesweeperProfile(scoreId);
  return {
    kind: 'game',
    categoryLabel: m.minesweeper_title(),
    title: game.displayName,
    subtitle: `${view === 'replay' ? m.minesweeper_replay_open() : m.minesweeper_profile_open()} · ${formatDurationMs(game.durationMs)}`,
    icon: 'gamepad',
    imageUrl: avatarUrl(game.userId),
  };
}

/**
 * ONE read of the open lives, shared by every live card of the moment (the list is the cheapest
 * read that names a live and, unlike opening one, takes no seat on its viewer cap).
 */
let openLivesRead: Promise<Awaited<ReturnType<typeof listOpenLives>>> | null = null;
function readOpenLives() {
  openLivesRead ??= listOpenLives().finally(() => {
    openLivesRead = null;
  });
  return openLivesRead;
}

async function fetchLivePreview(liveId: string): Promise<CanariLinkPreview> {
  const live = (await readOpenLives()).find((item) => item.id === liveId);
  // Ended, removed or never seen by this viewer: the list names none of them, one answer.
  if (!live) throw new UnreadableTargetError('live not in the open lives');
  let by: string | null = null;
  let imageUrl: string | null = avatarUrl(live.broadcasterId);
  if (live.associationId) {
    try {
      const asso = await getAssociation(live.associationId);
      by = asso.name;
      imageUrl = associationLogoSrc(asso.logoUrl) ?? imageUrl;
    } catch (err) {
      Log.d('LINK_PREVIEW', `live ${liveId}: association not read: ${String(err)}`);
    }
  }
  by ??= await resolveUserDisplayName(live.broadcasterId).catch((err: unknown) => {
    // The broadcaster's name is garnish: the card is complete without it.
    Log.d('LINK_PREVIEW', `live ${liveId}: broadcaster name not read: ${String(err)}`);
    return null;
  });
  return {
    kind: 'live',
    categoryLabel: m.live_card_badge(),
    title: live.title?.trim() || m.live_card_title(),
    subtitle: by ?? undefined,
    icon: 'radio',
    imageUrl,
  };
}

async function fetchBookingSpacePreview(spaceId: string): Promise<CanariLinkPreview> {
  const space = await getSpace(spaceId);
  let imageUrl: string | null = null;
  if (space.associationId) {
    try {
      imageUrl = associationLogoSrc((await getAssociation(space.associationId)).logoUrl);
    } catch (err) {
      Log.d('LINK_PREVIEW', `space ${spaceId}: association logo not read: ${String(err)}`);
    }
  }
  return {
    kind: 'space',
    categoryLabel: m.link_label_bookings(),
    title: space.name,
    subtitle: space.description?.trim()
      ? truncateForMeta(markdownToPlainText(space.description), 90)
      : m.link_label_booking_space(),
    icon: 'calendar-clock',
    imageUrl,
  };
}

/** The page card each entity kind falls to when it cannot be read: its section, never its name. */
function unreadableCardOf(target: CanariLinkTarget): CanariLinkPreview | null {
  switch (target.kind) {
    case 'game-player':
    case 'game-score':
      return pageCard(m.minesweeper_title(), 'gamepad');
    case 'calendar-event':
      return pageCard(m.link_label_calendar(), 'calendar');
    case 'live':
      return pageCard(m.link_label_lives(), 'radio');
    case 'booking-space':
      return pageCard(m.link_label_bookings(), 'calendar-clock');
    default:
      return null;
  }
}

/** Reads in flight, by href: a card drawn twice (a message and its reply, a feed and a chat) asks once. */
const previewReads = new Map<string, Promise<CanariLinkPreview | null>>();

/**
 * Loads title, subtitle, and optional image for a Canari in-app URL.
 * Results are cached per href string, and a read already on its way is joined, not repeated.
 */
export function fetchCanariLinkPreview(href: string): Promise<CanariLinkPreview | null> {
  const cached = previewCache.get(href);
  if (cached) return Promise.resolve(cached);
  const running = previewReads.get(href);
  if (running) return running;
  const read = readCanariLinkPreview(href).finally(() => previewReads.delete(href));
  previewReads.set(href, read);
  return read;
}

async function readCanariLinkPreview(href: string): Promise<CanariLinkPreview | null> {
  const target = parseCanariLinkTarget(href);
  if (!target) return null;

  try {
    let preview: CanariLinkPreview;
    switch (target.kind) {
      case 'post':
        preview = await fetchPostPreview(target.postId);
        break;
      case 'form':
      case 'guest-form':
        preview = await fetchFormPreview(target.formId);
        break;
      case 'association':
        preview = await fetchAssociationPreview(target.slug);
        break;
      case 'profile':
        preview = await fetchProfilePreview(target.userId);
        break;
      case 'community-invite':
        preview = await fetchCommunityInvitePreview(target.token, href);
        break;
      case 'group-invite':
        preview = await fetchGroupInvitePreview(target.token, href);
        break;
      case 'game-player':
        preview = await fetchGamePlayerPreview(target.userId);
        break;
      case 'game-score':
        preview = await fetchGameScorePreview(target.scoreId, target.view);
        break;
      case 'calendar-event':
        preview = await fetchEventPreview(target.eventId);
        break;
      case 'live':
        preview = await fetchLivePreview(target.liveId);
        break;
      case 'booking-space':
        preview = await fetchBookingSpacePreview(target.spaceId);
        break;
      case 'route':
        // A plain route has no entity behind it, so the badge falls back to the brand -
        // the in-app equivalent of the host chip an external card shows - and the label
        // is the title. Both carried the label before, printing it twice per card.
        preview = {
          kind: 'route',
          categoryLabel: CANARI_BADGE_LABEL,
          title: target.label,
          subtitle: m.link_preview_open_in_canari(),
          icon: target.icon,
        };
        break;
    }
    return cachePreview(href, preview);
  } catch (err) {
    // A 403/404 is the server's ANSWER (restricted, deleted): the generic card is correct and kept.
    // A transport failure is not an answer: the same generic card, but not remembered, so the next
    // card for this link asks again.
    const answered = err instanceof UnreadableTargetError || isUnreadableAnswer(err);
    Log.d(
      'LINK_PREVIEW',
      `${target.kind} ${pathWithoutFragment(href)}: ${answered ? 'unreadable by this viewer' : 'not reached'}: ${String(err)}`
    );
    const fallback: CanariLinkPreview = unreadableCardOf(target) ?? {
      kind: 'route',
      categoryLabel: CANARI_BADGE_LABEL,
      // The reader cannot see the target (or it did not answer): no name, no kind of thing.
      title: m.link_label_generic(),
      subtitle: m.link_preview_unavailable(),
    };
    return answered ? cachePreview(href, fallback) : fallback;
  }
}
