<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import {
    AtSign,
    CornerDownLeft,
    MessageCircle,
    Clock,
    CalendarClock,
    CalendarCheck,
    CalendarX,
    UserCheck,
    UserPlus,
    Cake,
    UserX,
    UserPen,
    UsersRound,
    KeyRound,
    ShieldAlert,
    CalendarCog,
    Newspaper,
    Repeat2,
    CalendarPlus,
    CalendarMinus,
    Bell,
    VideoOff,
    TriangleAlert,
    Banknote,
    Hourglass,
    CircleCheck,
    Undo2,
    HandCoins,
    CirclePause,
    Store,
    TrendingUp,
  } from '@lucide/svelte';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import {
    moderationNoticeSentence,
    moderationReasonLine,
    readModerationNoticeMeta,
  } from '$lib/moderation/notice';
  import CampusTrendThumb from './CampusTrendThumb.svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import { reactionTypeToEmoji } from '$lib/posts/reactions';
  import { formatRelative } from '$lib/utils/time';
  import { formatMentionsForPreview } from '$lib/utils/mentions.parse';
  import { stripInlineFormat } from '$lib/utils/chat/messageDisplay';
  import { mentionTokenInTextRegex, normalizeMentionUserId } from '$lib/utils/mentions';
  import { resolveUserDisplayName } from '$lib/utils/users/displayName';
  import type { PostNotification } from '$lib/posts/api';
  import {
    isKnownNotificationType,
    reportUnknownNotificationType,
  } from '$lib/posts/notificationTarget';
  import { formatNoticeSlot, readBookingNoticeMeta, reminderWhen } from '$lib/bookings/noticeText';
  import { Log } from '$lib/utils/Log';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { m } from '$lib/paraglide/messages';
  import type { ReportReason } from '$lib/moderation/reasons';

  interface Props {
    /** The notification to render. */
    notif: PostNotification;
    /**
     * Whether to draw this row as new. Deliberately NOT `notif.read`: both surfaces mark everything
     * read the moment they open, so a row styled from the live flag is new for one frame and then
     * indistinguishable. The caller passes a snapshot taken before that call.
     */
    unread: boolean;
    /** Called when the row is activated. */
    onOpen: () => void;
    /** Actor names merged into this row, newest first. */
    actorNames?: string[];
  }

  let { notif, unread, onOpen, actorNames = [notif.actorName] }: Props = $props();
  const otherActorCount = $derived(Math.max(0, actorNames.length - 1));

  /**
   * A TYPE THIS BUILD DOES NOT KNOW (a newer server, an older app). The chain below used to end in
   * the COMMENT branch, so such a row read "<actor> a commente : <title>" with a link to a post that
   * does not exist. It now renders a neutral sentence, is not activatable, and is logged once.
   */
  const isUnknownNotif = $derived(!isKnownNotificationType(notif.type));
  $effect(() => {
    if (isUnknownNotif) reportUnknownNotificationType(notif.type);
  });

  /**
   * THE STRIKE LADDER'S THREE NOTICES TO A BROADCASTER: a live a moderator cut (`live_cut`), the
   * right to broadcast suspended (`live_suspended`, WP-L8b), withdrawn (`live_withdrawn`) or given
   * back (`live_reinstated`, 1.7.0). The
   * server writes each with NO actor (`actorId` and `actorName` are `''`: which moderator acted is
   * not the broadcaster's to read) and `text` = the reason CODE, so the whole sentence is built
   * here, in the reader's locale, and the avatar is a neutral disc. None has a destination (a cut
   * live is deleted; a suspension's end is the pre-live screen's to say), hence the row is not
   * activatable, like an unknown type.
   */
  const LIVE_MODERATION_TEXT: Readonly<Record<string, () => string>> = {
    live_cut: m.notif_live_cut_text,
    live_suspended: m.notif_live_suspended_text,
    live_withdrawn: m.notif_live_withdrawn_text,
    live_reinstated: m.notif_live_reinstated_text,
  };
  /**
   * A MODERATION NOTICE (`moderation_notice`, decision 14, 1.9.0): which PLACE hid or deleted the
   * reader's content, or muted them - never who. Drawn through the same inert-or-openable row as the
   * ladder's notices: its sentence is built here from `meta`, and it opens the post only when it is
   * a hidden one (`meta.openable`, read-only). A `meta` this build cannot read is a neutral sentence.
   */
  const isModerationNotice = $derived(notif.type === 'moderation_notice');
  const moderationNotice = $derived(
    isModerationNotice ? readModerationNoticeMeta(notif.meta) : null
  );
  const liveModerationText = $derived(
    Object.hasOwn(LIVE_MODERATION_TEXT, notif.type)
      ? LIVE_MODERATION_TEXT[notif.type]()
      : isModerationNotice
        ? ((moderationNotice && moderationNoticeSentence(moderationNotice)) ??
          m.notif_unknown_type_text())
        : null
  );
  const isLiveModerationNotif = $derived(liveModerationText !== null);
  const LIVE_MODERATION_REASON_LABEL: Record<ReportReason, () => string> = {
    spam: m.moderation_reason_spam,
    harassment: m.moderation_reason_harassment,
    inappropriate: m.moderation_reason_inappropriate,
    other: m.moderation_reason_other,
  };
  /** The reason's label, or null for a code this build does not know (the sentence stands alone). */
  const liveModerationReason = $derived(
    isModerationNotice
      ? moderationNotice
        ? moderationReasonLine(moderationNotice)
        : null
      : isLiveModerationNotif && Object.hasOwn(LIVE_MODERATION_REASON_LABEL, notif.text)
        ? LIVE_MODERATION_REASON_LABEL[notif.text as ReportReason]()
        : null
  );
  const isInert = $derived(
    isUnknownNotif || (isLiveModerationNotif && !(moderationNotice?.openable === true))
  );

  /**
   * A NEW ITEM IN A GLOBAL ADMIN'S QUEUE (owner, 2026-11-18): a profile correction asked for, a
   * subject reported, an Alumni duplicate to attach - or a nickname reported in a community the reader
   * moderates (owner, 2026-12-01), which names where to judge it by the button's own label. The platform is the actor and the row carries no text - who asked and what
   * was reported are the queue's to show - so the whole sentence is built here, and the row opens the
   * queue (`notificationHref`). The server serves it only while the item waits, so it leaves this
   * list for every admin once one of them handles it.
   */
  const ADMIN_QUEUE_TEXT: Readonly<Record<string, () => string>> = {
    admin_profile_correction: m.notif_admin_profile_correction_text,
    admin_report: m.notif_admin_report_text,
    admin_alumni_duplicate: m.notif_admin_alumni_duplicate_text,
    admin_lydia_credential_refused: m.notif_admin_lydia_credential_refused_text,
    community_nickname_report: () =>
      m.notif_community_nickname_report_text({ button: m.chat_nicknames_open_button() }),
  };
  const adminQueueText = $derived(
    Object.hasOwn(ADMIN_QUEUE_TEXT, notif.type) ? ADMIN_QUEUE_TEXT[notif.type]() : null
  );
  const isAdminQueueNotif = $derived(adminQueueText !== null);

  /** Bumped once async name resolution completes, to re-render resolved mentions. */
  let resolveVersion = $state(0);

  /**
   * The body text, with `@[id]` tokens replaced by `@DisplayName`.
   *
   * This used to exist on the notifications page only, so the same notification read `@Marie` in the
   * page and `@[a3f2...]` in the bell dropdown - the divergence that comes free with a second copy
   * of a row. It lives with the row now, so there is one answer.
   */
  const bodyText = $derived.by(() => {
    void resolveVersion; // reactive dependency: re-run after names resolve
    return formatMentionsForPreview(stripInlineFormat(notif.text));
  });

  // Warm the display-name cache for anyone mentioned in this row, then re-render.
  $effect(() => {
    if (!notif.text) return;
    const re = mentionTokenInTextRegex();
    // A plain record rather than a Set: this is a local dedupe inside one effect run, and a Set
    // here trips `svelte/prefer-svelte-reactivity`, which cannot tell that nothing reads it.
    const seen: Record<string, true> = {};
    let match: RegExpExecArray | null;
    while ((match = re.exec(notif.text)) !== null) seen[normalizeMentionUserId(match[1])] = true;
    const ids = Object.keys(seen);
    if (ids.length === 0) return;
    let cancelled = false;
    void Promise.all(ids.map((id) => resolveUserDisplayName(id))).then(() => {
      if (!cancelled) resolveVersion++;
    });
    return () => {
      cancelled = true;
    };
  });

  /**
   * THE AGENDA'S FIVE, and why they are listed rather than pattern-matched on a prefix.
   *
   * A notification's type decides three things here - the badge glyph, its colour and the sentence -
   * and each one is a deliberate choice per type. A `startsWith('event_')` would make a sixth kind
   * silently inherit whatever the fallback is, which is exactly how these five spent their life in
   * the generic `{:else}` branch printing an English sentence the server had composed.
   */
  const EVENT_TYPES = [
    'event_proposed',
    'event_validated',
    'event_rejected',
    'event_updated',
    'event_deleted',
    'event_pending',
    'event_pending_coorganiser',
    'event_pending_spaces',
    'event_coorganiser_accepted',
  ] as const;
  const isEventNotif = $derived((EVENT_TYPES as readonly string[]).includes(notif.type));
  /**
   * THE TWO OPENINGS told to an association's followers (engagement WP-4), named for the same reason:
   * the ASSOCIATION opened a booking space or published an event. `text` is the space's name or the
   * event's title, empty for a space reached by its link only.
   */
  const OPENING_TEXT: Readonly<Record<string, () => string>> = {
    booking_open: m.notif_booking_open_text,
    event_open: m.notif_event_open_text,
  };
  const isOpeningNotif = $derived(Object.hasOwn(OPENING_TEXT, notif.type));

  /**
   * THE TWO PUBLICATION NOTICES, which spent their life reading "a commente :".
   *
   * Reported by the user on 2026-09-17: an association's post said the association had COMMENTED on
   * something. Three things were wrong at once and all three came from the same place - the generic
   * `{:else}` that ends this chain is the COMMENT branch, so any type it does not name inherits the
   * comment sentence, the comment glyph and the comment colour. The push already said "a publie"
   * (`notif_social_association_post_title` in `strings.xml`), so the phone and the page disagreed
   * about the same row, which is exactly what the `EVENT_TYPES` docblock above predicted would
   * happen again.
   *
   * ONE SENTENCE FOR BOTH, because the native tables use one for both: `actorName` is the
   * association for the first and the author for the second, and "a publie" is true either way.
   * The AVATAR is what separates them, and that is decided further down from `associationId`.
   */
  const POST_TYPES = ['association_post', 'followed_post'] as const;
  const isPostNotif = $derived((POST_TYPES as readonly string[]).includes(notif.type));

  /**
   * THE TWO REPUBLICATION NOTICES (D38), named for the same reason as the two above: left to the
   * `{:else}` they would read "a commente". `actorName` is an ASSOCIATION in both - the one that
   * republished, or the one proposing - so both draw its avatar.
   */
  const REPOST_TYPES = ['association_repost', 'repost_proposed'] as const;
  const isRepostNotif = $derived((REPOST_TYPES as readonly string[]).includes(notif.type));
  /**
   * A MEMBER'S REPOST (WP-F6), named for the same reason: a PERSON the reader follows reposted a
   * post, so it draws that person's avatar, and the body is the post's opening.
   */
  const isMemberRepostNotif = $derived(notif.type === 'member_repost');
  /**
   * FRIENDS' ACTIVITY (engagement WP-9), named for the same reason: a PERSON the reader follows
   * reacted to or commented on a post the reader sees, so it draws that person's avatar, and the
   * body is the POST's opening - never the comment, never the reaction.
   */
  const isFriendNotif = $derived(
    notif.type === 'friend_reaction' || notif.type === 'friend_comment'
  );
  /**
   * A CO-ORGANISATION PROPOSAL (D39), named for the same reason: the ORGANISING association asks,
   * and the body is the event's title.
   */
  const isCoorganiseNotif = $derived(notif.type === 'coorganise_proposed');
  /**
   * A CAMPUS TREND (engagement WP-10), named for the same reason - and NOT A PERSON (owner,
   * 2026-11-10): nobody acted, so the row draws no actor name ("Quelqu'un") and no initials disc.
   * It reads "Suggestion :" and the post's opening; a post with no text says what it shows
   * (`meta.media`, written by the server from its first attachment) rather than a colon followed
   * by nothing, and the avatar is that picture or the trend glyph (`CampusTrendThumb`).
   */
  const isCampusTrend = $derived(notif.type === 'campus_trend');
  const trendMedia = $derived.by<'photo' | 'video' | null>(() => {
    const media = notif.meta?.media;
    return media === 'photo' || media === 'video' ? media : null;
  });
  const trendOpening = $derived(
    bodyText ||
      (trendMedia === 'photo'
        ? m.notif_campus_trend_photo()
        : trendMedia === 'video'
          ? m.notif_campus_trend_video()
          : m.notif_campus_trend_untitled())
  );
  /**
   * WHO THE READER FOLLOWS THAT LIKED IT (owner, 2026-11-10: friends' activity is no longer a
   * notification - the trend names them instead): `meta.likedBy`, written per reader by the server,
   * is one followed account's name and how many others reacted; drawn after the opening as
   * " - aimée par Léa et 9 autres", one sentence per count form. Null when the row names nobody.
   */
  const trendLikedBy = $derived.by<string | null>(() => {
    const likedBy = notif.meta?.likedBy as { name?: unknown; others?: unknown } | undefined;
    if (!likedBy || typeof likedBy.name !== 'string' || !likedBy.name) return null;
    const others = typeof likedBy.others === 'number' ? Math.max(0, Math.floor(likedBy.others)) : 0;
    if (others === 0) return m.notif_campus_trend_liked_by({ name: likedBy.name });
    if (others === 1) return m.notif_campus_trend_liked_by_one({ name: likedBy.name });
    return m.notif_campus_trend_liked_by_many({ name: likedBy.name, count: others });
  });
  /**
   * THE THREE REQUESTS TO AN AUTHOR (D38b), named for the same reason. A request is asked BY an
   * association, so it draws the association's avatar; its answer is given by the AUTHOR, a person,
   * whose avatar the two answers draw. The body is the post's opening either way.
   */
  const PERSONAL_REPOST_TYPES = [
    'repost_personal_requested',
    'repost_personal_accepted',
    'repost_personal_refused',
  ] as const;
  const isPersonalRepostNotif = $derived(
    (PERSONAL_REPOST_TYPES as readonly string[]).includes(notif.type)
  );
  /** The actor is an association, whose logo stands in for a person's avatar. */
  const actorIsAssociation = $derived(
    (notif.type === 'association_post' ||
      // A mention in an association's post names the association, never its writer (decision 11).
      notif.type === 'mention' ||
      isRepostNotif ||
      isCoorganiseNotif ||
      notif.type === 'repost_personal_requested' ||
      isOpeningNotif ||
      // A form's opening reminder is the ASSOCIATION's (owner, 2026-11-17): its logo, not the
      // system actor's profile. A row written before that carries no association and keeps the
      // neutral avatar.
      notif.type === 'form_reminder' ||
      // The association whose form waits for the member's cash, like the opening reminder.
      notif.type === 'form_cash_expiring' ||
      // The same for the balance of a payment in two times: the association asks for it.
      notif.type === 'form_balance_due' ||
      // An organiser of an association space cancelled or booked: the association acted (WP-N).
      notif.type === 'booking_cancelled' ||
      notif.type === 'booking_added' ||
      notif.type === 'booking_changed' ||
      notif.type === 'booking_removed' ||
      // The reminder carries the booked space's owning association (owner, 2026-10-30). A reminder
      // written before that, or for a link-only / personal space, has none: it keeps the neutral
      // avatar - a data gap in old rows, not a fallback path (logged below).
      notif.type === 'booking_reminder' ||
      // The event reminder carries the owning association, except a neutral ("Campus") event, which
      // names none: that row keeps the platform's avatar by design.
      notif.type === 'event_reminder') &&
      !!notif.associationId
  );
  $effect(() => {
    if (notif.type === 'booking_reminder' && !notif.associationId) {
      Log.d('NOTIF', 'booking reminder without an association: neutral avatar', {
        id: notif.id,
      });
    }
  });
  /**
   * THE TWO ANSWERS TO A PROFILE CORRECTION REQUEST (WP4b), listed for the same reason as the agenda's
   * five: a type this chain does not name would inherit the COMMENT sentence, glyph and colour. The
   * actor is the platform; `text` holds the admin's note on a refusal, shown after the sentence.
   */
  const PROFILE_TYPES = [
    'profile_correction_applied',
    'profile_correction_refused',
    'alumni_merge_done',
  ] as const;
  /**
   * A FOLLOW REQUEST AND ITS ACCEPTANCE (WP-F4), named for the same reason: left to the `{:else}`
   * they would read "a commente". The actor is a PERSON either way - the one asking, or the one who
   * said yes - and there is no text: the sentence is the whole notice.
   */
  const FOLLOW_TYPES = ['follow_request', 'follow_accepted'] as const;
  const isFollowNotif = $derived((FOLLOW_TYPES as readonly string[]).includes(notif.type));
  const isProfileNotif = $derived((PROFILE_TYPES as readonly string[]).includes(notif.type));
  /**
   * THE BOOKINGS' FOUR (WP-N), named for the same reason. `text` is the PLACE - or the organiser's
   * word for a cancellation (Q-R3), the place and the time for a reminder - and is EMPTY for a space
   * reached by its link only (Q-R5): the sentence then stands alone. The reminder has no actor (the
   * platform), so its sentence is the whole of it, like a moderation notice.
   */
  const BOOKING_TEXT: Readonly<Record<string, () => string>> = {
    booking_cancelled: m.notif_booking_cancelled_text,
    booking_withdrawn: m.notif_booking_withdrawn_text,
    booking_added: m.notif_booking_added_text,
    // An edit (owner, 2026-11-02): the booking moved, or the reader was taken off it.
    booking_changed: m.notif_booking_changed_text,
    booking_removed: m.notif_booking_removed_text,
    // A booking made on a space the reader manages (opt-in, decision 2026-12-13): a PERSON acted.
    booking_new: m.notif_booking_new_text,
  };
  /**
   * A delegate (a list) paused or resumed by its receiver, or a delegation request told to the
   * receiver (owner, 2026-12-01): the same whole-sentence row, naming the entity.
   */
  const isDelegationNotif = $derived(
    notif.type === 'delegation_revoked' ||
      notif.type === 'delegation_receiver_not_ready' ||
      notif.type === 'delegation_resumed' ||
      notif.type === 'delegation_requested'
  );
  /**
   * An association's Lydia payments became active or were paused (system actor): a whole sentence
   * naming the association, so the row carries no actor name before it.
   */
  const isLydiaPaymentsNotif = $derived(
    notif.type === 'lydia_payments_active' ||
      notif.type === 'lydia_payments_paused' ||
      notif.type === 'lydia_cashier_added' ||
      notif.type === 'lydia_responsable_handed_over' ||
      isDelegationNotif
  );
  /** The whole sentence of a Lydia or delegation notice, naming the entity the row stores. */
  const lydiaNoticeText = $derived(
    notif.type === 'lydia_payments_active'
      ? m.notif_lydia_payments_active_text({ name: notif.text })
      : notif.type === 'lydia_payments_paused'
        ? // A bridge's switch back (`meta.bridge`): payments did NOT stop, the historical account
          // collects again - a global admin's row, worded as such.
          notif.meta?.bridge === 'switched-back'
          ? m.notif_lydia_bridge_switched_back_text({ name: notif.text })
          : m.notif_lydia_payments_paused_text({ name: notif.text })
        : notif.type === 'delegation_revoked'
          ? m.notif_delegation_revoked_text({ name: notif.text })
          : notif.type === 'delegation_receiver_not_ready'
            ? m.notif_delegation_receiver_not_ready_text({ name: notif.text })
            : notif.type === 'delegation_resumed'
              ? m.notif_delegation_resumed_text({ name: notif.text })
              : notif.type === 'delegation_requested'
                ? m.notif_delegation_requested_text({ name: notif.text })
                : notif.type === 'lydia_responsable_handed_over'
                  ? m.notif_lydia_responsable_handed_over_text({ name: notif.text })
                  : m.notif_lydia_cashier_added_text({ name: notif.text })
  );
  /** An association refunded the reader (system actor): a whole sentence naming the association. */
  const isLydiaRefundNotif = $derived(notif.type === 'lydia_refund_issued');
  const isBookingReminder = $derived(notif.type === 'booking_reminder');
  /**
   * THE REMINDER BEFORE AN EVENT THE READER JOINED (owner, 2026-12-24): worded from `meta` (title and
   * start), in the reader's language and clock; a row without usable `meta` reads the title alone.
   */
  const isEventReminder = $derived(notif.type === 'event_reminder');
  const eventReminderSentence = $derived.by(() => {
    if (!isEventReminder) return null;
    const meta = notif.meta ?? {};
    const title = typeof meta.title === 'string' && meta.title ? meta.title : notif.text;
    const start = typeof meta.startsAt === 'string' ? new Date(meta.startsAt) : null;
    if (!start || Number.isNaN(start.getTime())) {
      Log.d('NOTIF', 'event reminder without a usable start: the title alone', { id: notif.id });
      return m.notif_event_reminder_text_plain({ title });
    }
    const when = new Intl.DateTimeFormat(intlLocale(), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    }).format(start);
    return m.notif_event_reminder_text({ title, when });
  });
  const isBookingNotif = $derived(isBookingReminder || Object.hasOwn(BOOKING_TEXT, notif.type));
  /** The place and slot of a cancellation / withdrawal / booking; null (drawn as before) when `meta` is absent. */
  const bookingNotice = $derived(
    isBookingNotif && !isBookingReminder ? readBookingNoticeMeta(notif.meta) : null
  );
  /**
   * The reminder's sentence, as of its sending (`createdAt`). A row written before the reminder
   * carried `meta` (or one whose zone this runtime refuses) keeps the old sentence: a data gap,
   * logged at debug so it is counted rather than silent.
   */
  const reminderSentence = $derived.by(() => {
    if (!isBookingReminder) return null;
    const meta = readBookingNoticeMeta(notif.meta);
    const when = meta
      ? reminderWhen(meta.startsAt, notif.createdAt, meta.timeZone, meta.reminderMinutes)
      : null;
    if (!when) {
      if (notif.meta == null) {
        Log.d('NOTIF', 'booking reminder without meta (old row): the old sentence', {
          id: notif.id,
        });
      } else {
        Log.w('NOTIF', 'booking reminder meta unusable: the old sentence', { id: notif.id });
      }
    }
    return when;
  });
  const bookingSlot = $derived(
    bookingNotice ? formatNoticeSlot(bookingNotice.startsAt, bookingNotice.timeZone) : null
  );

  /**
   * A refusal carries its reason after a newline - the one thing a reader cannot reconstruct from
   * the title. Split here so the title can stay italic and the reason can read as prose.
   */
  const eventLines = $derived(bodyText.split(/\r?\n/));
  /**
   * The answer on ONE moved session of a series (owner, 2026-12-24): `meta.occurrenceStart` is the
   * session's original instant and `meta.eventTitle` the event's own title (the row's `text` also
   * carries the date, for the push). The sentence is built here, in the reader's locale.
   */
  const moveStart = $derived.by(() => {
    const raw = notif.meta?.occurrenceStart;
    if (typeof raw !== 'string') return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  });
  const moveDate = $derived(
    moveStart
      ? new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'long' }).format(moveStart)
      : ''
  );
  const eventTitle = $derived(
    moveStart && typeof notif.meta?.eventTitle === 'string' ? notif.meta.eventTitle : eventLines[0]
  );
  const eventReason = $derived(eventLines.slice(1).join(' ').trim());

  /**
   * The badge fill, per type.
   *
   * The reference puts a small coloured disc on the ACTOR'S avatar rather than replacing the avatar
   * with a type icon, so the row answers "who" and "what" in that order - which is the order the eye
   * wants them. Canari's per-type colours survive the move; only their size and place change.
   */
  const badgeClass = $derived(
    notif.type === 'reaction'
      ? 'bg-pink-500 text-white'
      : notif.type === 'mention'
        ? 'bg-accent text-on-accent'
        : notif.type === 'reply'
          ? 'bg-blue-500 text-white'
          : notif.type === 'form_reminder' ||
              notif.type === 'form_waitlist_promoted' ||
              notif.type === 'form_waitlist_promoted_payment_due'
            ? 'bg-purple-500 text-white'
            : notif.type === 'form_paid_over_capacity' ||
                notif.type === 'form_paid_over_capacity_refund' ||
                notif.type === 'form_cash_pending' ||
                notif.type === 'delegation_requested' ||
                notif.type === 'form_cash_expiring' ||
                notif.type === 'form_balance_due' ||
                notif.type === 'form_stale_open' ||
                notif.type === 'association_request_pending' ||
                notif.type === 'association_request_decided' ||
                notif.type === 'lydia_payments_paused' ||
                notif.type === 'delegation_revoked' ||
                notif.type === 'delegation_receiver_not_ready'
              ? 'bg-accent text-on-accent'
              : notif.type === 'event_rejected'
                ? 'bg-red-500 text-white'
                : notif.type === 'event_pending' ||
                    notif.type === 'event_pending_coorganiser' ||
                    notif.type === 'event_pending_spaces'
                  ? 'bg-accent text-on-accent'
                  : isEventNotif || isCoorganiseNotif || isOpeningNotif
                    ? 'bg-sky-600 text-white'
                    : isPostNotif ||
                        isRepostNotif ||
                        isPersonalRepostNotif ||
                        isFriendNotif ||
                        isCampusTrend
                      ? 'bg-indigo-500 text-white'
                      : isFollowNotif || notif.type === 'birthday'
                        ? 'bg-accent text-on-accent'
                        : notif.type === 'profile_correction_refused'
                          ? 'bg-red-500 text-white'
                          : isAdminQueueNotif
                            ? 'bg-accent text-on-accent'
                            : isUnknownNotif
                              ? 'bg-gray-500 text-white'
                              : isLiveModerationNotif
                                ? 'bg-red-500 text-white'
                                : 'bg-green-600 text-white'
  );

  // ONE GEOMETRY, BECAUSE THERE IS ONE SURFACE. These were `compact ? a : b`, and `compact` was
  // passed by exactly one caller: the 320px bell dropdown, deleted on 2026-09-14 when the bell
  // became a link to this page. A second shape nothing asks for is a second shape nobody checks.
  const avatarBox = 'h-14 w-14';
  // 20px on a 56px disc: the 28px one hid half of the initials (design audit M9).
  const badgeBox = 'h-5 w-5';
  const glyph = 11;
</script>

<Button
  variant="bare"
  disabled={isInert}
  aria-disabled={isInert}
  onclick={onOpen}
  class="flex w-full items-start gap-3 rounded-lg px-2 py-2.5 text-left transition-colors disabled:opacity-100 aria-disabled:opacity-100 {isInert
    ? 'cursor-default'
    : 'hover:bg-black/5 dark:hover:bg-white/10'}"
>
  <!--
    Actor avatar with the type badge punched out of its lower-right corner. The ring is the row's
    own ground, not a colour: it is what separates the badge from the photo behind it without
    drawing an outline. It is 3 px thick and sits a little further out, so on a birthday it clears the
    festive ring around the photo instead of cutting it (docs/wiki/birthdays.md, decision 3).
  -->
  <span class="relative shrink-0 {avatarBox}">
    {#if isLiveModerationNotif}
      <span
        class="bg-cn-border/60 text-text-muted flex h-full w-full items-center justify-center rounded-full"
        aria-hidden="true"
        data-notif-live-cut-avatar
      >
        {#if isModerationNotice}
          <ShieldAlert size={24} />
        {:else}
          <VideoOff size={24} />
        {/if}
      </span>
    {:else if isCampusTrend}
      <CampusTrendThumb postId={notif.postId} media={trendMedia} />
    {:else if actorIsAssociation}
      <AssociationAvatar
        id={notif.associationId ?? notif.actorId}
        name={notif.actorName}
        logoUrl={notif.associationLogoUrl}
        fill
      />
    {:else}
      <Avatar userId={notif.actorId} fill fallbackLabel={notif.actorName} />
    {/if}
    <span
      class="ring-cn-surface absolute -right-1 -bottom-1 flex items-center justify-center rounded-full ring-3 {badgeBox} {badgeClass}"
      aria-hidden="true"
    >
      {#if notif.type === 'reaction'}
        <span class="leading-none" style:font-size="{glyph}px">
          <EmojiText text={reactionTypeToEmoji(notif.text)} />
        </span>
      {:else if notif.type === 'mention'}
        <AtSign size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'reply'}
        <CornerDownLeft size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'form_reminder'}
        <Clock size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'form_waitlist_promoted'}
        <CircleCheck size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'form_waitlist_promoted_payment_due'}
        <Banknote size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'form_paid_over_capacity'}
        <TriangleAlert size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'form_paid_over_capacity_refund'}
        <Undo2 size={glyph} strokeWidth={2.75} />
      {:else if
        notif.type === 'form_cash_expiring' ||
        notif.type === 'form_cash_pending' ||
        notif.type === 'form_balance_due'
      }
        <Banknote size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'form_stale_open'}
        <Hourglass size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'association_request_pending'}
        <UserPlus size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'association_request_decided'}
        {#if notif.meta?.outcome === 'accepted'}
          <UserCheck size={glyph} strokeWidth={2.75} />
        {:else}
          <UserX size={glyph} strokeWidth={2.75} />
        {/if}
      {:else if notif.type === 'lydia_payments_active' || notif.type === 'delegation_resumed'}
        <CircleCheck size={glyph} strokeWidth={2.75} />
      {:else if
        notif.type === 'lydia_payments_paused' ||
        notif.type === 'delegation_revoked' ||
        notif.type === 'delegation_receiver_not_ready'
      }
        <CirclePause size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'delegation_requested'}
        <HandCoins size={glyph} strokeWidth={2.75} />
      {:else if
        notif.type === 'lydia_cashier_added' || notif.type === 'lydia_responsable_handed_over'
      }
        <Store size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'lydia_refund_issued'}
        <Undo2 size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'event_proposed'}
        <CalendarClock size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'event_validated'}
        <CalendarCheck size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'event_rejected' || notif.type === 'event_deleted'}
        <CalendarX size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'event_updated'}
        <CalendarCog size={glyph} strokeWidth={2.75} />
      {:else if
        notif.type === 'event_pending' ||
        notif.type === 'event_pending_coorganiser' ||
        notif.type === 'event_pending_spaces'
      }
        <CalendarClock size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'profile_correction_applied' || notif.type === 'alumni_merge_done'}
        <UserCheck size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'profile_correction_refused'}
        <UserX size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'admin_profile_correction'}
        <UserPen size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'admin_report' || notif.type === 'community_nickname_report'}
        <ShieldAlert size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'admin_alumni_duplicate'}
        <UsersRound size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'admin_lydia_credential_refused'}
        <KeyRound size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'follow_request'}
        <UserPlus size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'follow_accepted'}
        <UserCheck size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'birthday'}
        <Cake size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'booking_cancelled'}
        <CalendarX size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'booking_withdrawn'}
        <CalendarMinus size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'booking_added' || notif.type === 'booking_new'}
        <CalendarPlus size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'booking_changed'}
        <CalendarClock size={glyph} strokeWidth={2.75} />
      {:else if notif.type === 'booking_removed'}
        <CalendarMinus size={glyph} strokeWidth={2.75} />
      {:else if isBookingReminder || isEventReminder}
        <Clock size={glyph} strokeWidth={2.75} />
      {:else if isPostNotif}
        <Newspaper size={glyph} strokeWidth={2.75} />
      {:else if isCampusTrend}
        <TrendingUp size={glyph} strokeWidth={2.75} />
      {:else if isRepostNotif || isPersonalRepostNotif}
        <Repeat2 size={glyph} strokeWidth={2.75} />
      {:else if isCoorganiseNotif || isOpeningNotif}
        <CalendarPlus size={glyph} strokeWidth={2.75} />
      {:else if isUnknownNotif}
        <Bell size={glyph} strokeWidth={2.75} />
      {:else if isLiveModerationNotif && isModerationNotice}
        <ShieldAlert size={glyph} strokeWidth={2.75} />
      {:else if isLiveModerationNotif}
        <VideoOff size={glyph} strokeWidth={2.75} />
      {:else}
        <MessageCircle size={glyph} strokeWidth={2.75} />
      {/if}
    </span>
  </span>

  <div class="min-w-0 flex-1">
    <!--
      ONE COLOUR FOR THE WHOLE SENTENCE, and the read state is what changes it. Canari used to paint
      the actor's name dark and the rest muted, which reads as two pieces of information; the
      reference paints the whole line one colour and leans on weight 600 for the names, so what the
      colour carries is "have I seen this" and nothing else.
    -->
    <p class="text-sm leading-snug {unread ? 'text-text-main' : 'text-text-muted'}">
      {#if isUnknownNotif}
        {m.notif_unknown_type_text()}
      {:else if isLiveModerationNotif}
        <span class="font-semibold">{liveModerationText}</span>
      {:else if isBookingReminder}
        <span class="font-semibold">{reminderSentence ?? m.notif_booking_reminder_text()}</span>
      {:else if isEventReminder}
        <span class="font-semibold"><EmojiText text={eventReminderSentence ?? ''} /></span>
      {:else if isLydiaPaymentsNotif}
        <span class="font-semibold"><EmojiText text={lydiaNoticeText} /></span>
      {:else if isLydiaRefundNotif}
        <span class="font-semibold">
          <EmojiText text={m.notif_lydia_refund_issued_text({ name: notif.text })} />
        </span>
      {:else if isCampusTrend}
        <span class="font-semibold">{m.notif_campus_trend_text()}</span>
      {:else if isAdminQueueNotif}
        <span class="font-semibold">{adminQueueText}</span>
      {:else if notif.type === 'event_pending_spaces'}
        <!-- No actor: the sentence is about the event's spaces, and the actor may be a platform admin. -->
      {:else}
        <span class="font-semibold">
          <EmojiText text={actorNames[0] || m.notif_actor_unknown()} />
        </span>
      {/if}
      {#if
        isUnknownNotif ||
        isLiveModerationNotif ||
        isBookingReminder ||
        isEventReminder ||
        isLydiaPaymentsNotif ||
        isLydiaRefundNotif ||
        isCampusTrend ||
        isAdminQueueNotif ||
        notif.type === 'event_pending_spaces'
      }
        <!-- Neutral and unlinked: nothing more to say about a type this build cannot read. -->
      {:else if otherActorCount === 1}
        {m.notif_grouped_one_other()}
      {:else if otherActorCount > 1}
        {m.notif_grouped_many_others({ count: otherActorCount })}
      {/if}
      {#if notif.type === 'reaction'}
        {m.notif_reaction_text()}
      {:else if notif.type === 'mention'}
        {m.notif_mention_text()}
      {:else if notif.type === 'reply'}
        {m.notif_reply_text()}
      {:else if notif.type === 'form_reminder'}
        <EmojiText text={bodyText} />
      {:else if notif.type === 'form_waitlist_promoted'}
        <!-- A waiting answer became a registration: the actor is the association, the row's text
             the form's title; the sentence is this build's. -->
        {m.notif_form_waitlist_promoted_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if notif.type === 'form_waitlist_promoted_payment_due'}
        <!-- The same promotion on a paid online form: the place is HELD for the payment, for the
             online hold, so the sentence says to pay it in time. -->
        {m.notif_form_waitlist_promoted_payment_due_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if notif.type === 'form_paid_over_capacity'}
        <!-- A payment landed on a full form: the sentence is built here, in the reader's locale,
             from the type and the form's title - the only data the server stores on the row. A payer
             on the form's waiting list keeps their place (`meta.payerInLine`): the refund is owed
             only if they are never registered. -->
        {notif.meta?.payerInLine === true
          ? m.notif_form_paid_over_capacity_waitlisted_text()
          : m.notif_form_paid_over_capacity_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if notif.type === 'form_paid_over_capacity_refund'}
        <!-- The same payment over capacity, told to who can REFUND it (owner, 2026-12-01): the
             row opens the purchases of the association that took it. -->
        {notif.meta?.payerInLine === true
          ? m.notif_form_paid_over_capacity_refund_waitlisted_text()
          : m.notif_form_paid_over_capacity_refund_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if notif.type === 'form_cash_pending'}
        <!-- The cash answers waiting for the managers' validation, with no number: a count
             written in the row would be frozen while the queue moves. The form's title is the
             row's text. -->
        {m.notif_form_cash_pending_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if notif.type === 'form_cash_expiring'}
        <!-- The member's cash answer is about to expire: the sentence is this build's, the form's
             title the only data the row carries. -->
        {m.notif_form_cash_expiring_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if notif.type === 'form_balance_due'}
        <!-- The balance of the member's registration is due soon: the sentence is this build's, the
             form's title the only data the row carries. -->
        {m.notif_form_balance_due_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if notif.type === 'form_stale_open'}
        <!-- The question put to a form left open: the sentence is built here, from the type and the
             form's title. The row opens the form's responses, where the three answers are. -->
        {m.notif_form_stale_open_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if notif.type === 'association_request_pending'}
        <!-- A student's request waits for the BDE managers: the requester is the actor, the entity's
             name the row's text. The row opens the decision queue. -->
        {m.notif_association_request_pending_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if notif.type === 'association_request_decided'}
        <!-- The answer to the reader's own request, built here from `meta.outcome` in their locale;
             a refusal carries the BDE's optional reason in `meta.reason`. -->
        {notif.meta?.outcome === 'accepted'
          ? m.notif_association_request_accepted_text()
          : m.notif_association_request_refused_text()}
        <span class="italic">
          <EmojiText text={bodyText} />
        </span>{#if typeof notif.meta?.reason === 'string' && notif.meta.reason}
          &#32;- <EmojiText text={notif.meta.reason} />
        {/if}
      {:else if isLydiaPaymentsNotif || isLydiaRefundNotif || isAdminQueueNotif}
        <!-- The whole sentence is the first span above; nothing follows it. -->
      {:else if isLiveModerationNotif}
        {#if liveModerationReason}{isModerationNotice ? '' : '- '}{liveModerationReason}{/if}
      {:else if isEventNotif}
        <!-- Built HERE, in the reader's own locale, from a type and a title - never printed back
             from a sentence the server composed. That is the whole repair. -->
        {notif.type === 'event_proposed'
          ? m.notif_event_proposed_text()
          : moveStart && notif.type === 'event_validated'
            ? m.notif_event_move_validated_text({ date: moveDate })
            : moveStart && notif.type === 'event_rejected'
              ? m.notif_event_move_rejected_text({ date: moveDate })
              : notif.type === 'event_validated'
                ? m.notif_event_validated_text()
                : notif.type === 'event_rejected'
                  ? m.notif_event_rejected_text()
                  : notif.type === 'event_updated'
                    ? m.notif_event_updated_text()
                    : notif.type === 'event_pending'
                      ? m.notif_event_pending_text()
                      : notif.type === 'event_pending_spaces'
                        ? m.notif_event_pending_spaces_text()
                        : notif.type === 'event_pending_coorganiser'
                          ? notif.meta?.audience === 'validators'
                            ? m.notif_event_pending_coorganiser_validators_text()
                            : m.notif_event_pending_coorganiser_text()
                          : notif.type === 'event_coorganiser_accepted'
                            ? m.notif_event_coorganiser_accepted_text()
                            : m.notif_event_deleted_text()}
        <span class="italic"><EmojiText text={eventTitle} /></span>{#if eventReason}
          &#32;- <EmojiText text={eventReason} />
        {/if}
      {:else if isProfileNotif}
        {notif.type === 'alumni_merge_done'
          ? m.notif_alumni_merge_done_text()
          : notif.type === 'profile_correction_applied'
            ? m.notif_profile_correction_applied_text()
            : m.notif_profile_correction_refused_text()}
        {#if bodyText}
          <span class="italic"><EmojiText text={bodyText} /></span>
        {/if}
      {:else if isPostNotif}
        {m.notif_post_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if isMemberRepostNotif}
        {m.notif_member_repost_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if isFriendNotif}
        {notif.type === 'friend_reaction'
          ? m.notif_friend_reaction_text()
          : m.notif_friend_comment_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if isCampusTrend}
        <!-- Engagement WP-10: nobody acted; "Suggestion :" is drawn above, here the post's opening. -->
        <span class="italic"><EmojiText text={trendOpening} /></span>
        {#if trendLikedBy}
          <span data-notif-trend-liked-by>- <EmojiText text={trendLikedBy} /></span>
        {/if}
      {:else if isRepostNotif}
        {notif.type === 'repost_proposed'
          ? m.notif_repost_proposed_text()
          : m.notif_association_repost_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if isPersonalRepostNotif}
        {notif.type === 'repost_personal_requested'
          ? m.notif_repost_personal_requested_text()
          : notif.type === 'repost_personal_accepted'
            ? m.notif_repost_personal_accepted_text()
            : m.notif_repost_personal_refused_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if isBookingNotif}
        {#if !isBookingReminder}{BOOKING_TEXT[notif.type]()}{/if}
        {#if bookingNotice}
          <!-- The space, then the slot on the space's clock in the reader's locale; the organiser's
               word (`meta.word`, plain text) on its own line. -->
          {#if bookingNotice.place}
            <span class="italic">
              <EmojiText text={bookingNotice.place} />
            </span>{#if bookingSlot}&#32;&#183;&#32;{/if}
          {/if}{bookingSlot ?? ''}
          {#if bookingNotice.word}
            <span class="mt-0.5 block whitespace-pre-line italic">
              <EmojiText text={m.notif_booking_word_quoted({ word: bookingNotice.word })} />
            </span>
          {/if}
        {:else if bodyText}
          <span class="italic"><EmojiText text={bodyText} /></span>
        {/if}
      {:else if isFollowNotif}
        {notif.type === 'follow_request'
          ? m.notif_follow_request_text()
          : m.notif_follow_accepted_text()}
      {:else if notif.type === 'birthday'}
        <!-- A followed person's birthday (docs/wiki/birthdays.md): the sentence is the whole notice. -->
        {m.notif_birthday_text()}
      {:else if isCoorganiseNotif}
        {m.notif_coorganise_proposed_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {:else if isOpeningNotif}
        {OPENING_TEXT[notif.type]()}
        {#if bodyText}
          <span class="italic"><EmojiText text={bodyText} /></span>
        {/if}
      {:else if !isUnknownNotif && !isEventReminder}
        {m.notif_comment_text()}
        <span class="italic"><EmojiText text={bodyText} /></span>
      {/if}
    </p>
    <!--
      The timestamp carries the unread signal, in the brand colour. The reference uses its own accent
      blue here; Canari's accent is the yellow, and an app with no other blue in its palette calling
      "unread" blue is the incoherence this pass exists to remove.
    -->
    <p class="mt-0.5 text-xs {unread ? 'text-accent-text font-semibold' : 'text-text-muted'}">
      {formatRelative(notif.createdAt)}
    </p>
  </div>

  <!-- The dot's slot is ALWAYS laid out (invisible when read), so the text column is the same width
       whichever rows a filter keeps: no row's text reflows when "Tout" becomes "Non lu". -->
  <span
    class="bg-accent mt-2 h-2.5 w-2.5 shrink-0 rounded-full {unread ? '' : 'invisible'}"
    aria-hidden="true"
    data-unread-dot-slot
  ></span>
</Button>
