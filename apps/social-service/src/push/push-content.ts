import { Logger } from '@nestjs/common';

/**
 * WHAT a server-composed push says, never the sentence that says it.
 *
 * The services are the one layer that does not know the recipient's language: no header carries it
 * and no column stores it. Every sentence here used to be composed server-side anyway - the post
 * notifications in French, the form reminders in English - so a French user got English reminders
 * and an English user got French comments, and neither could be fixed by translating anything.
 *
 * So the composition MOVES. A push now carries a `contentKey` from the closed set below plus at
 * most two pieces of data that are not translatable - a person's name and one variable fragment -
 * and the device builds the sentence from its own two-language table (`strings.xml` /
 * `Localizable.strings`), through the locale the user chose inside Canari. This is exactly what the
 * message-reaction push already does; it is the only push that was right, and this makes it the
 * rule rather than the exception.
 *
 * Storing a `locale` column server-side would be the wrong repair: it would make the server
 * authoritative about a preference that lives in the app, and leave every future sentence composed
 * in the one place that cannot know who is reading.
 */

/** The closed set of sentences a server-composed push may be. Native tables key off these. */
export type PushContentKey =
  | 'social_mention'
  | 'social_reply'
  | 'social_comment'
  | 'social_reaction'
  | 'social_association_post'
  | 'social_followed_post'
  | 'social_association_repost'
  | 'social_member_repost'
  | 'social_friend_reaction'
  | 'social_friend_comment'
  | 'social_campus_trend'
  | 'social_campus_trend_photo'
  | 'social_campus_trend_video'
  | 'social_repost_proposed'
  | 'social_repost_personal_requested'
  | 'social_coorganise_proposed'
  | 'social_live_started'
  | 'social_live_mention'
  | 'social_follow_request'
  | 'social_follow_accepted'
  | 'social_birthday'
  | 'social_live_cut'
  | 'social_live_suspended'
  | 'social_live_withdrawn'
  | 'social_live_reinstated'
  | 'social_admin_profile_correction'
  | 'social_admin_report'
  | 'social_admin_alumni_duplicate'
  | 'social_alumni_merge_done'
  | 'social_community_nickname_report'
  | 'social_booking_cancelled'
  | 'social_booking_withdrawn'
  | 'social_booking_added'
  | 'social_booking_reminder'
  | 'social_booking_changed'
  | 'social_booking_removed'
  | 'social_booking_new'
  | 'social_quiet_activity'
  | 'social_gallery_new_photos'
  | 'social_booking_open'
  | 'social_event_open'
  | 'social_event_reminder'
  | 'form_opening_soon'
  | 'form_open'
  | 'form_paid_over_capacity'
  | 'form_paid_over_capacity_waitlisted'
  | 'form_waitlist_promoted'
  | 'form_waitlist_promoted_payment_due'
  | 'lydia_payments_active'
  | 'lydia_payments_paused'
  | 'lydia_refund_issued'
  | 'delegation_revoked'
  | 'delegation_receiver_not_ready'
  | 'delegation_resumed'
  | 'event_proposed'
  | 'event_validated'
  | 'event_rejected'
  | 'event_updated'
  | 'event_deleted'
  | 'event_pending'
  | 'event_pending_coorganiser'
  | 'event_coorganiser_accepted';

/**
 * WHERE THE NOTIFICATION'S PICTURE COMES FROM - never a URL, always an id.
 *
 * A social push used to carry no picture at all: `showSimpleNotification` on Android built a
 * notification with a small icon and nothing else, so a post from an association arrived as a line
 * of grey text while a MESSAGE from the same association's officer arrived with their face on it.
 * Reported by the user on 2026-09-17, who asked for the association's logo in both the notifications
 * tab (shipped in #781) and the notification itself (this).
 *
 * **IT IS AN ID AND NEVER A PATH OR A URL, AND THAT IS THE WHOLE SAFETY ARGUMENT.** A push payload
 * is composed server-side but arrives over a transport nobody here owns, and a field naming a
 * location would let whoever can write one point a background service at any host - a fetch made
 * with the device's own network identity, before any app code runs. An id can only ever be
 * concatenated into the one route the device already knows: `/api/mls/push/avatar/<id>` for a
 * person, `/api/media/public/<id>` for a public object. A malformed id fetches nothing and the
 * notification falls back to initials.
 *
 * The two kinds are NOT interchangeable and must not be collapsed into one field: the user route is
 * PushSecret-authenticated and the public-media route is not, so which one to call is a decision
 * that has to survive the wire rather than be guessed at from the shape of a string.
 */
export type PushIcon =
  /** A person: fetched through the PushSecret-authenticated avatar proxy. */
  | { kind: 'user'; userId: string }
  /** A public media object - an association logo: fetched unauthenticated, as a browser would. */
  | { kind: 'publicMedia'; mediaId: string }
  /**
   * The PLATFORM (the system actor): the devices draw the Canari mark. It carries no id and no
   * location. It is a kind of its own because "no picture" is ambiguous on the wire: an association
   * without a logo and an anonymous actor also send none, and those must NOT look written by Canari.
   */
  | { kind: 'system' };

/**
 * An association's logo media id, or `null` when it is not an id this may concatenate.
 *
 * IT TAKES THE ID COLUMN, AND THE FIRST VERSION PARSED THE URL BESIDE IT. `associations` stores
 * both `logoMediaId` - written only by the upload path, from what the media-service answered - and
 * `logoUrl`, a display string the same path builds as `/api/media/public/<id>?v=<updatedAt>`. The
 * push icon read the URL and matched it against a `$`-anchored public-media path, so the
 * cache-buster every re-uploaded logo carries made it match nothing: **40 of the 91 associations on
 * production, measured 2026-09-21**, and every one of them pushed the publishing member's FACE in
 * place of the logo. That is what a reader reported on 0.18.17.
 *
 * Widening the pattern to tolerate a query is the wrong repair and the spec says why: the anchor
 * was deliberate, and `?redirect=https://...` is exactly what it refuses. The fact was never in the
 * URL to begin with - **carry the discriminator from where it is already KNOWN**, which is the
 * column next to it, written by the server and reachable from no DTO.
 *
 * The shape check stays, one level narrower. Nothing but an id may ever leave this service (see
 * {@link PushIcon}), and an id read from a column is still a string read rather than trusted.
 */
export function publicMediaIconId(mediaId: string | null | undefined): string | null {
  const id = (mediaId ?? '').trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

/**
 * One push's content, as data rather than prose.
 *
 * `legacyTitle` / `legacyBody` are the sentences as they read today, sent ALONGSIDE the key for
 * clients built before 2026-08-19, which read `title` and `body` and know nothing of `contentKey`.
 * Dropping them would blank the notification on every phone already installed. They come out with
 * the shim - see `docs/wiki/legacy-compatibility.md`.
 */
export type PushContent = {
  key: PushContentKey;
  /** A person's name. Never translated, and empty when nobody in particular acted. */
  actorName: string;
  /**
   * The one variable fragment, and what it means is fixed per key:
   * - `social_mention` / `social_reply` / `social_comment`: the text the author typed
   * - `social_reaction`: the reaction itself (an emoji)
   * - `social_association_post` / `social_followed_post`: the opening of the post's own text
   * - `social_campus_trend`: the opening of the post's own text, EMPTY for a post with no text and
   *   no picture or video (the device then words it "une publication"); `social_campus_trend_photo`
   *   / `_video`: nothing, always empty
   * - `social_live_started`: nothing, always empty
   * - `social_live_mention`: the live's title, empty when it has none
   * - the three live moderation keys (`social_live_cut`, `_suspended`, `_withdrawn`): nothing, always
   *   empty - the reason is a WORD, so it stays on the in-app row, which the client words
   * - the two form reminder keys: nothing, always empty
   * - `social_alumni_merge_done`: nothing, always empty - the sentence is fixed
   * - the three admin queue keys (`social_admin_profile_correction`, `social_admin_report`,
   *   `social_admin_alumni_duplicate`) and `social_community_nickname_report`: nothing,
   *   always empty - the content-free rule
   * - `form_paid_over_capacity` and `form_paid_over_capacity_waitlisted`: the form's own title -
   *   never the payer's name, never the amount
   * - `form_waitlist_promoted` and `form_waitlist_promoted_payment_due`: the form's own title
   *   (`actorName` is its association, or empty)
   * - the two `lydia_payments_*` keys: the association's name, nothing else
   * - the five event keys: the event's own title, which is not translatable either
   * - the four booking keys (WP-N): the PLACE of the booking (its space, and its column when it has
   *   several), or for `social_booking_cancelled` the organiser's own word when one was sent (Q-R3);
   *   for `social_booking_reminder` the place followed by the start time on the space's clock.
   *   EMPTY on a space reached by its link only (Q-R5): a lock screen never names such a space, and
   *   the device then shows the key's fixed sentence
   * - `social_booking_open` / `social_event_open` (engagement WP-4): the booking space's name, the
   *   event's title - EMPTY for a space reached by its link only (Q-R5)
   */
  arg: string;
  /**
   * A number the sentence needs, set by two key families only: the three campus-trend keys, where it
   * is how many OTHER accounts reacted besides the named `actorName` ("et 9 autres"), and
   * `social_comment` / `social_reaction` on the reader's own post (2026-11-14), where it is how many
   * OTHER people did the same among the post's unread rows ("Alice et 4 autres ont commenté"). Sent
   * as `contentCount` (decimal) and absent everywhere else - absent means absent, as for the icon.
   */
  count?: number;
  legacyTitle: string;
  legacyBody: string;
  /** The picture to draw, when this push has one. See `PushIcon`. */
  icon?: PushIcon;
};

/**
 * How much of a piece of user text a push may carry.
 *
 * A notification is a lock-screen line, not the content: the number is the one the comment
 * notifications have used since they were written, lifted here when publications became a second
 * caller rather than copied into them.
 */
const PREVIEW_MAX = 60;

/**
 * The opening of a piece of user text, ellipsed, for a push that shows what was written.
 *
 * Measured in what a reader SEES: the Markdown is removed first ({@link markdownToPreviewText}),
 * and a mention counts as a name ({@link MENTION_WIDTH}), never as its token.
 *
 * THE ELLIPSIS COUNTS TOWARDS THE BOUND, which is a two-character change from the inline version
 * this replaces. That one reserved THREE characters for a ONE-character `…` - the arithmetic
 * of `...` applied to a single glyph - so it cut comment previews at 58 while its own constant
 * said 60. Nothing depended on either number; a bound that does not mean what it says is the part
 * worth not copying forward.
 */
export function previewOf(text: string): string {
  const plain = markdownToPreviewText(text);
  // Walk the text in the units a reader sees: a character, or a whole mention counted as a name.
  const units: string[] = [];
  let last = 0;
  for (const m of plain.matchAll(MENTION_TOKEN_RE)) {
    const start = m.index ?? 0;
    units.push(...plain.slice(last, start));
    units.push(m[0]);
    last = start + m[0].length;
  }
  units.push(...plain.slice(last));
  const width = (u: string) => (u.length > 1 ? MENTION_WIDTH : 1);
  if (units.reduce((sum, u) => sum + width(u), 0) <= PREVIEW_MAX) return plain;
  let kept = '';
  let used = 0;
  for (const u of units) {
    if (used + width(u) > PREVIEW_MAX - 1) break;
    kept += u;
    used += width(u);
  }
  return kept.trimEnd() + '…';
}

/**
 * What a mention costs in {@link PREVIEW_MAX}: roughly a name, which is what the reader sees.
 *
 * Its token is 67 characters - more than the whole preview - so counting it as written cut a post
 * that opens on a mention down to its first word (2026-09-28). A mention is also never split: half
 * of one is neither a name the app can resolve nor text a reader can use.
 */
const MENTION_WIDTH = 12;

/**
 * `@[userId]` - the inline mention token of posts and comments: 64 hex characters (the OIDC sub).
 * Global, so every use goes through `matchAll`/`replace` and none keeps a stale `lastIndex`.
 */
export const MENTION_TOKEN_RE = /(?<![\\[])@\[([0-9a-f]{64})\]/gi;

/**
 * The Markdown of a post or comment as ONE LINE OF PLAIN TEXT, for a notification.
 *
 * A notification quoted the source as written, so the opening of a post read `## Soirée **ce
 * soir**` on a lock screen and in the app's list alike (user, 2026-09-28). Each construct is
 * removed BY ITS SHAPE - a heading marker at the start of a line, emphasis around a word - and
 * never by deleting the characters wholesale, which is what would turn `Saint-Étienne` into
 * `Saint Étienne` and `snake_case` into `snakecase`.
 *
 * Mention tokens are KEPT: the app resolves them to names itself, and the push path resolves them
 * on the server (`PostNotificationsService.renderMentionsForPush`) because a phone's push handler
 * has no name directory.
 */
export function markdownToPreviewText(markdown: string): string {
  return (
    markdown
      // A backslash escape is the character it escapes, and that character must survive every
      // rule below - so it is parked as its code point first and put back last.
      .replace(/\\([\\`*_{}[\]()#+\-.!~|>])/g, (_e, c: string) => `\uE000${c.codePointAt(0)}\uE001`)
      // Fenced code: the fences go, the code stays - it is still what was written.
      .replace(/^\s*(```|~~~)[^\n]*$/gm, '')
      // Line-leading markers: heading, blockquote, list item, task box.
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s{0,3}>\s?/gm, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, '')
      // A horizontal rule, and a table's separator row, say nothing at all.
      .replace(/^\s*(?:[-*_]\s*){3,}$/gm, '')
      .replace(/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, '')
      // Images keep their description, links their text; an autolink is just its address.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(^|[^@])\[([^\]]+)\]\([^)]*\)/g, '$1$2')
      .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
      // Inline code, then emphasis - the delimiters around a word, not the characters anywhere.
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
      .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1$2')
      .replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1$2')
      // A table row - a line that STARTS with a pipe - reads as its cells. A pipe anywhere else
      // is text someone typed.
      .replace(/^\s*\|(.*)$/gm, (_row, cells: string) =>
        cells
          .split('|')
          .map((c) => c.trim())
          .filter(Boolean)
          .join(' - ')
      )
      .replace(/\uE000(\d+)\uE001/g, (_e, n: string) => String.fromCodePoint(Number(n)))
      // One line: a notification has no paragraphs.
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** Someone mentioned the recipient. */
export function mentionContent(actorName: string, preview: string, icon?: PushIcon): PushContent {
  return {
    key: 'social_mention',
    icon,
    actorName,
    arg: preview,
    legacyTitle: `${actorName} t'a mentionné`,
    legacyBody: preview || 'Tu as été mentionné dans un commentaire',
  };
}

/** Someone replied to the recipient's comment. */
export function replyContent(actorName: string, preview: string, icon?: PushIcon): PushContent {
  return {
    key: 'social_reply',
    icon,
    actorName,
    arg: preview,
    legacyTitle: `${actorName} a répondu`,
    legacyBody: preview || 'Nouvelle réponse',
  };
}

/** Someone commented on the recipient's post. */
export function commentContent(
  actorName: string,
  preview: string,
  icon?: PushIcon,
  others?: number
): PushContent {
  return {
    key: 'social_comment',
    icon,
    actorName,
    arg: preview,
    ...(others !== undefined ? { count: others } : {}),
    legacyTitle: `${actorName} a commenté`,
    legacyBody: preview || 'Nouveau commentaire',
  };
}

/**
 * The emoji of each post reaction TYPE, which is what `Post.reactions` stores: the French LABEL
 * ("Marteau"), not the emoji. Twin of `REACTIONS` in `frontend/src/lib/posts/reactions.ts`, the
 * list the picker draws from.
 *
 * It exists because the push said `a réagi Marteau à votre publication` (user, 2026-10-08): both
 * callers handed the stored label to {@link reactionContent}, whose `arg` is documented as the
 * emoji. The conversion belongs HERE, once, on the server that holds the label - the phone cannot
 * know the picker's list, and a client composing a sentence from a label would need a second copy.
 */
const REACTION_EMOJI: Readonly<Record<string, string>> = {
  "J'aime": '❤️',
  "J'adore": '😍',
  Rire: '😂',
  Triste: '😢',
  Joyeux: '😊',
  Énervé: '😠',
  Canari: '🐤',
  Marteau: '🔨',
};

const reactionLogger = new Logger('PushContent');

/**
 * The emoji a stored reaction type stands for.
 *
 * An unknown type answers with the stored label itself, and says so at `warn`: it means the two
 * lists have drifted and a reaction was added on one side only. The label is what the person
 * picked, so the sentence stays true; inventing a heart would state a reaction nobody gave.
 */
export function reactionTypeToEmoji(reactionType: string): string {
  const emoji = REACTION_EMOJI[reactionType];
  if (emoji) return emoji;
  reactionLogger.warn(
    `[NOTIFY] unknown reaction type "${reactionType}" - sent as its label. ` +
      'REACTION_EMOJI and frontend REACTIONS have drifted.'
  );
  return reactionType;
}

/**
 * Someone reacted to the recipient's post.
 *
 * The only key whose TITLE names no actor, so the actor travels in the body instead - which is why
 * the native side composes title and body per key rather than from one shared shape.
 */
export function reactionContent(
  actorName: string,
  reaction: string,
  icon?: PushIcon,
  others?: number
): PushContent {
  return {
    key: 'social_reaction',
    icon,
    actorName,
    arg: reaction,
    ...(others !== undefined ? { count: others } : {}),
    legacyTitle: 'Nouvelle réaction',
    legacyBody: `${actorName} a réagi ${reaction} à ta publication`,
  };
}

/**
 * What a form reminder names (owner, 2026-11-17, "the reminder names who and what"): the
 * association that runs the form (the actor, so the row and the push stop reading "Canari") and the
 * form's title. Both empty for a form that has neither, and the sentence then reads as it always did.
 */
export interface FormReminderSubject {
  formTitle?: string | null;
  associationName?: string | null;
  /** The association's logo, when it has a usable one: the push's picture. */
  icon?: PushIcon;
}

const quoted = (title: string) => `« ${title} »`;

/**
 * A watched form opens in five minutes. The actor is the association, when the form has one: it is
 * who runs the form, and nobody acted on the person.
 */
export function formOpeningSoonContent(subject: FormReminderSubject = {}): PushContent {
  const title = subject.formTitle?.trim() ?? '';
  const association = subject.associationName?.trim() ?? '';
  return {
    key: 'form_opening_soon',
    ...(subject.icon ? { icon: subject.icon } : {}),
    actorName: association,
    arg: title,
    legacyTitle: association
      ? `${association} : formulaire bientôt ouvert`
      : 'Formulaire bientôt ouvert',
    legacyBody: title
      ? `${quoted(title)} ouvre dans 5 minutes !`
      : 'Un formulaire que tu suis ouvre dans 5 minutes !',
  };
}

/** A watched form is now open: names its association and its title (same subject as above). */
export function formOpenContent(subject: FormReminderSubject = {}): PushContent {
  const title = subject.formTitle?.trim() ?? '';
  const association = subject.associationName?.trim() ?? '';
  return {
    key: 'form_open',
    ...(subject.icon ? { icon: subject.icon } : {}),
    actorName: association,
    arg: title,
    legacyTitle: association ? `${association} : formulaire ouvert !` : 'Formulaire ouvert !',
    legacyBody: title
      ? `${quoted(title)} est disponible - dépêche-toi, les places sont limitées !`
      : 'Le formulaire est disponible - dépêche-toi, les places sont limitées !',
  };
}

/**
 * A PLACE WAS FREED AND THE READER, FIRST ON THE FORM'S WAITING LIST, IS NOW REGISTERED (owner,
 * 2026-11-23, `waitlist.ts`). The one push of the waiting list: moving up in rank sends none
 * (principle 3, "Votre attention n'est pas à vendre"). Names the association that runs the form
 * (the actor, and its logo the picture) and the form's title, like the form reminders; the sentence
 * sends the reader to the form, where a payment still owed is shown - never an amount on a lock
 * screen.
 */
export function formWaitlistPromotedContent(subject: FormReminderSubject = {}): PushContent {
  const title = subject.formTitle?.trim() ?? '';
  const association = subject.associationName?.trim() ?? '';
  return {
    key: 'form_waitlist_promoted',
    ...(subject.icon ? { icon: subject.icon } : {}),
    actorName: association,
    arg: title,
    legacyTitle: association
      ? `${association} : une place s'est libérée`
      : "Une place s'est libérée",
    legacyBody: title
      ? `Tu es inscrit à ${quoted(title)}. Ouvre le formulaire pour voir ton inscription.`
      : 'Tu es inscrit au formulaire. Ouvre-le pour voir ton inscription.',
  };
}

/**
 * A PLACE WAS FREED FOR THE READER, FIRST ON A PAID FORM'S WAITING LIST, AND IS HELD FOR THEIR
 * PAYMENT (`payment_due`, `waitlist.ts`): the place is theirs for the online hold
 * (`PENDING_PAYMENT_HOLD_SECONDS`) counted from the promotion, and goes to the next in line if it is
 * not paid by then - so the sentence says so, where the plain promotion's says "registered". NO
 * DURATION IN THE TEXT: a push may arrive late (a phone offline, a notice retried by
 * `tellPending`), and "within 30 minutes" would then promise time the hold no longer has; the form
 * page shows the hold as it stands. Never an amount on a lock screen: the form shows it.
 */
export function formWaitlistPromotedPaymentDueContent(
  subject: FormReminderSubject = {}
): PushContent {
  const title = subject.formTitle?.trim() ?? '';
  const association = subject.associationName?.trim() ?? '';
  return {
    key: 'form_waitlist_promoted_payment_due',
    ...(subject.icon ? { icon: subject.icon } : {}),
    actorName: association,
    arg: title,
    legacyTitle: association ? `${association} : une place t'est gardée` : "Une place t'est gardée",
    legacyBody: title
      ? `Une place s'est libérée sur ${quoted(title)} : règle-la pour la garder, elle passe sinon au suivant sur la liste.`
      : "Une place s'est libérée : règle-la pour la garder, elle passe sinon au suivant sur la liste.",
  };
}

/**
 * A PAYMENT LANDED ON A FORM THAT WAS ALREADY FULL, and its managers owe a refund
 * (`paid_over_capacity`, forms.md). Told to the form's owner and its `MANAGE_FORMS` holders.
 *
 * THE FORM'S TITLE IS THE ONLY DATA, deliberately: a lock screen is read by whoever holds the
 * phone, so who paid and how much stay on the responses page, behind the organiser's own session.
 * No actor - nobody acted on the organiser; a payment provider answered.
 */
export function formPaidOverCapacityContent(formTitle: string): PushContent {
  return {
    key: 'form_paid_over_capacity',
    actorName: '',
    arg: formTitle,
    legacyTitle: 'Paiement sur un formulaire complet',
    legacyBody: `« ${formTitle} » : un paiement est arrivé alors que le formulaire était complet. Remboursement à faire.`,
  };
}

/**
 * The same payment over capacity, paid by a person ON THE FORM'S WAITING LIST: their place is kept,
 * and their turn converts the paid answer to a registration (`planPromotion`, `waitlist.ts`) - so
 * the refund is owed only if they are never promoted. The form's title is the only data.
 */
export function formPaidOverCapacityWaitlistedContent(formTitle: string): PushContent {
  return {
    key: 'form_paid_over_capacity_waitlisted',
    actorName: '',
    arg: formTitle,
    legacyTitle: 'Paiement sur un formulaire complet',
    legacyBody: `« ${formTitle} » : un paiement est arrivé alors que le formulaire était complet. La personne garde sa place sur la liste d'attente ; remboursement à faire seulement si elle n'est jamais inscrite.`,
  };
}

/**
 * An association's Lydia payments became ACTIVE, told to its `MANAGE_PAYOUT_ACCOUNT` holders.
 * The association's name is the only data and there is no actor: the system answered.
 */
export function lydiaPaymentsActiveContent(associationName: string): PushContent {
  return {
    key: 'lydia_payments_active',
    actorName: '',
    arg: associationName,
    legacyTitle: 'Paiements Lydia actifs',
    legacyBody: `Les paiements Lydia de ${associationName} sont actifs.`,
  };
}

/**
 * An association's Lydia payments were PAUSED: Lydia refused a payment request (the Business is
 * not validated or is blocked). Same recipients, same single datum as the active notice.
 */
export function lydiaPaymentsPausedContent(associationName: string): PushContent {
  return {
    key: 'lydia_payments_paused',
    actorName: '',
    arg: associationName,
    legacyTitle: 'Paiements Lydia suspendus',
    legacyBody: `Les paiements Lydia de ${associationName} sont suspendus : Lydia a refusé une demande de paiement.`,
  };
}

/**
 * An entity collecting through a payment delegation (a list) stopped collecting or collects again,
 * told to its shop managers (owner review of #2967). The entity's name is the only datum; the
 * reason is the key, so each is its own sentence.
 */
export function delegationNoticeContent(
  notice: 'revoked' | 'receiver-not-ready' | 'resumed',
  associationName: string
): PushContent {
  switch (notice) {
    case 'revoked':
      return {
        key: 'delegation_revoked',
        actorName: '',
        arg: associationName,
        legacyTitle: 'Paiements en pause',
        legacyBody: `L'association qui recevait les paiements de ${associationName} a mis fin à la délégation : ses paiements sont en pause.`,
      };
    case 'receiver-not-ready':
      return {
        key: 'delegation_receiver_not_ready',
        actorName: '',
        arg: associationName,
        legacyTitle: 'Paiements en pause',
        legacyBody: `L'association qui reçoit les paiements de ${associationName} ne peut plus les encaisser : ses paiements sont en pause.`,
      };
    case 'resumed':
      return {
        key: 'delegation_resumed',
        actorName: '',
        arg: associationName,
        legacyTitle: 'Paiements rétablis',
        legacyBody: `Les paiements de ${associationName} reprennent.`,
      };
  }
}

/**
 * A payer was REFUNDED through Canari (lot 4): the association's name is the one datum, the amount
 * stays in the app (the payer opens the notifications list).
 */
export function lydiaRefundIssuedContent(associationName: string): PushContent {
  return {
    key: 'lydia_refund_issued',
    actorName: '',
    arg: associationName,
    legacyTitle: 'Remboursement',
    legacyBody: `${associationName} t'a remboursé un paiement.`,
  };
}

/** The structured half of the FCM data payload, merged into whatever the caller already sends. */
export function pushContentData(content: PushContent): Record<string, string> {
  return {
    contentKey: content.key,
    actorName: content.actorName,
    contentArg: content.arg,
    ...(content.count !== undefined ? { contentCount: String(content.count) } : {}),
    // ONE FIELD PER KIND, and neither is emitted when there is no picture: an empty string in an
    // FCM data payload is a present key with a falsy value, which every native reader then has to
    // remember to test for. Absent means absent.
    ...(content.icon?.kind === 'user' ? { iconUserId: content.icon.userId } : {}),
    ...(content.icon?.kind === 'publicMedia' ? { iconMediaId: content.icon.mediaId } : {}),
    // The Canari mark, for the system actor only (`pushIconOf`). Absent for every other push.
    ...(content.icon?.kind === 'system' ? { iconSystem: '1' } : {}),
  };
}

/**
 * AN EVENT WAS PROPOSED AND IS WAITING FOR A CALENDAR MANAGER.
 *
 * The half that did not exist. `createCalendarEvent` notified the proposing association whenever the
 * BDE acted, and told the BDE NOTHING when a proposal landed - so the pending queue was a page
 * somebody had to remember to open. A queue nobody is told about is a queue nobody drains.
 */
export function eventProposedContent(actorName: string, eventTitle: string): PushContent {
  return {
    key: 'event_proposed',
    actorName,
    arg: eventTitle,
    legacyTitle: 'Événement à valider',
    legacyBody: `${actorName} propose « ${eventTitle} »`,
  };
}

/**
 * The five answers a calendar manager can give, one key each.
 *
 * ONE KEY PER ANSWER RATHER THAN ONE KEY PLUS AN `action` ARGUMENT, because `arg` is defined as the
 * one piece of data that is NOT translatable and "validated" is a word. That is exactly how the
 * sentence ended up composed server-side in English: the verb travelled as data.
 */
export function eventValidatedContent(actorName: string, eventTitle: string): PushContent {
  return {
    key: 'event_validated',
    actorName,
    arg: eventTitle,
    legacyTitle: 'Événement validé',
    legacyBody: `« ${eventTitle} » a été validé par le BDE`,
  };
}

export function eventRejectedContent(actorName: string, eventTitle: string): PushContent {
  return {
    key: 'event_rejected',
    actorName,
    arg: eventTitle,
    legacyTitle: 'Événement refusé',
    legacyBody: `« ${eventTitle} » a été refusé par le BDE`,
  };
}

export function eventUpdatedContent(actorName: string, eventTitle: string): PushContent {
  return {
    key: 'event_updated',
    actorName,
    arg: eventTitle,
    legacyTitle: 'Événement modifié',
    legacyBody: `« ${eventTitle} » a été modifié par le BDE`,
  };
}

export function eventDeletedContent(actorName: string, eventTitle: string): PushContent {
  return {
    key: 'event_deleted',
    actorName,
    arg: eventTitle,
    legacyTitle: 'Événement supprimé',
    legacyBody: `« ${eventTitle} » a été supprimé par le BDE`,
  };
}

/**
 * The fifth answer, and the only one a calendar manager does not give: a validated event whose
 * DATES moved returns to the queue by itself, so the association is told its event has left the
 * public agenda. Without this the demotion is visible only to whoever performed it.
 */
export function eventPendingContent(actorName: string, eventTitle: string): PushContent {
  return {
    key: 'event_pending',
    actorName,
    arg: eventTitle,
    legacyTitle: 'Événement à revalider',
    legacyBody: `« ${eventTitle} » doit être revalidé : ses dates ont changé`,
  };
}

/**
 * The same return to the queue for the OTHER reason (WP-Q2, F7): a partner association accepted to
 * co-organise a validated event, which widens its reach with no validation behind the new part. Its
 * own key, so the reason is the sentence - never a sentence parsed out of a title.
 */
export function eventPendingCoorganiserContent(actorName: string, eventTitle: string): PushContent {
  return {
    key: 'event_pending_coorganiser',
    actorName,
    arg: eventTitle,
    legacyTitle: 'Événement à revalider',
    legacyBody: `« ${eventTitle} » doit être revalidé : une association a accepté de co-organiser`,
  };
}

/**
 * A partner association ACCEPTED to co-organise an event that was ALREADY waiting for validation
 * (WP-COORG-ACCEPT-NOTICE): nothing went back to the queue, so the sentence must not say "to
 * revalidate" - the organiser is only told who joined. Its own key, like every reason.
 */
export function eventCoorganiserAcceptedContent(
  actorName: string,
  eventTitle: string
): PushContent {
  return {
    key: 'event_coorganiser_accepted',
    actorName,
    arg: eventTitle,
    legacyTitle: 'Co-organisation acceptée',
    legacyBody: `Une association a accepté de co-organiser « ${eventTitle} »`,
  };
}

/**
 * An association published, and everyone with the feed is told.
 *
 * TWO KEYS AND NOT ONE WITH A FLAG, for the reason the four calendar answers are four keys: the
 * distinction is a WORD, and a word travelling as data is how a sentence ends up composed on the
 * one layer that cannot know the reader's language. An association announcing to the whole school
 * and someone you chose to follow posting are different sentences, read for different reasons.
 *
 * `actorName` is the ASSOCIATION's name, not the member who pressed publish. The reader follows
 * the association; which of its officers typed the post is not information they asked for, and
 * `post.authorId` is still what the notification row records for the deep link.
 */
export function associationPostContent(
  associationName: string,
  preview: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_association_post',
    icon,
    actorName: associationName,
    arg: preview,
    legacyTitle: `${associationName} a publié`,
    legacyBody: preview || 'Nouvelle publication',
  };
}

/** Someone the recipient follows published. */
export function followedPostContent(
  actorName: string,
  preview: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_followed_post',
    icon,
    actorName,
    arg: preview,
    legacyTitle: `${actorName} a publié`,
    legacyBody: preview || 'Nouvelle publication',
  };
}

/**
 * An association republished a post the recipient could not see until then (D38). `actorName` is
 * the REPUBLISHING association; `arg` the post's opening.
 */
export function associationRepostContent(
  associationName: string,
  preview: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_association_repost',
    icon,
    actorName: associationName,
    arg: preview,
    legacyTitle: `${associationName} a relayé une publication`,
    legacyBody: preview || 'Nouvelle publication',
  };
}

/**
 * A person the recipient follows reposted a post the recipient could not see until then (WP-F6).
 * `actorName` is the REPOSTER; `arg` the post's opening.
 */
export function memberRepostContent(
  reposterName: string,
  preview: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_member_repost',
    icon,
    actorName: reposterName,
    arg: preview,
    legacyTitle: `${reposterName} a republié une publication`,
    legacyBody: preview || 'Nouvelle publication',
  };
}

/**
 * An account the recipient follows reacted to a post the recipient can see (engagement WP-9,
 * friends' activity, docs/wiki/engagement.md). `actorName` is the person who reacted; `arg` is the
 * opening of the POST's own text - never the reaction, never anything of the reader's.
 */
export function friendReactionContent(
  actorName: string,
  preview: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_friend_reaction',
    icon,
    actorName,
    arg: preview,
    legacyTitle: `${actorName} a réagi à une publication`,
    legacyBody: preview || 'Voir la publication',
  };
}

/**
 * An account the recipient follows commented on a post the recipient can see (engagement WP-9).
 * `actorName` is the writer; `arg` is the opening of the POST's text, never the comment's.
 */
export function friendCommentContent(
  actorName: string,
  preview: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_friend_comment',
    icon,
    actorName,
    arg: preview,
    legacyTitle: `${actorName} a commenté une publication`,
    legacyBody: preview || 'Voir la publication',
  };
}

/** What a campus trend's post shows when it has no text: its first picture or video, or neither. */
export type TrendMedia = 'photo' | 'video' | null;

/**
 * WHO OF THE READER'S FOLLOWED ACCOUNTS LIKED A TRENDING POST (owner, 2026-11-10: friends' activity
 * is no longer a notification of its own - the trend names them instead): ONE of them by name, and
 * how many OTHER accounts reacted to the post. `null` when none of the accounts the reader follows
 * reacted (or none of them shares their activity).
 */
export type TrendLikedBy = { name: string; others: number } | null;

/** The French sentence of {@link TrendLikedBy}, for the legacy body - the devices word their own. */
function likedByFrench(likedBy: NonNullable<TrendLikedBy>): string {
  if (likedBy.others <= 0) return `Aimée par ${likedBy.name}`;
  if (likedBy.others === 1) return `Aimée par ${likedBy.name} et 1 autre personne`;
  return `Aimée par ${likedBy.name} et ${likedBy.others} autres`;
}

/**
 * A post of the recipient's space took off (engagement WP-10, campus trends), told as a SUGGESTION
 * (owner, 2026-11-10): the title is "Suggestion : " followed by the post's opening. A post with no
 * text never reads as a colon followed by nothing: its first picture or video names it
 * (`social_campus_trend_photo` / `_video`), and a post with neither text nor either - a poll, a
 * file - takes the base key with an empty `arg`, which the device words "Suggestion : une
 * publication".
 *
 * THE BODY NAMES THE READER'S FOLLOWED ACCOUNTS WHO LIKED IT, when any did (`likedBy`): `actorName`
 * is that account's name and `count` how many others reacted, and the device words "Aimée par Léa et
 * 9 autres" - one sentence per count form (none, one, several), chosen by every native table from
 * `count`, so the plural is exact in French and English. With nobody to name, `actorName` is empty
 * and the body the fixed "Une publication qui fait réagir ton espace" - an anonymous post stays
 * anonymous either way: only REACTORS the reader follows are named, never the author.
 */
export function campusTrendContent(
  preview: string,
  media: TrendMedia = null,
  likedBy: TrendLikedBy = null
): PushContent {
  const named = likedBy
    ? { actorName: likedBy.name, count: Math.max(0, likedBy.others) }
    : { actorName: '' };
  const legacyBody = likedBy
    ? likedByFrench(likedBy)
    : 'Une publication qui fait réagir ton espace';
  if (!preview && media === 'photo') {
    return {
      key: 'social_campus_trend_photo',
      ...named,
      arg: '',
      legacyTitle: 'Suggestion : une photo',
      legacyBody,
    };
  }
  if (!preview && media === 'video') {
    return {
      key: 'social_campus_trend_video',
      ...named,
      arg: '',
      legacyTitle: 'Suggestion : une vidéo',
      legacyBody,
    };
  }
  return {
    key: 'social_campus_trend',
    ...named,
    arg: preview,
    legacyTitle: `Suggestion : ${preview || 'une publication'}`,
    legacyBody,
  };
}

/**
 * Another association proposes a post to one the recipient may publish for (D38). `actorName` is
 * the PROPOSING association; `arg` the post's opening.
 */
export function repostProposedContent(
  associationName: string,
  preview: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_repost_proposed',
    icon,
    actorName: associationName,
    arg: preview,
    legacyTitle: `${associationName} propose de relayer une publication`,
    legacyBody: preview || 'Publication à relayer',
  };
}

/**
 * An association asks the recipient - the AUTHOR - to let it republish their personal post (D38b).
 * `actorName` is the ASKING association; `arg` the post's opening.
 */
export function repostPersonalRequestedContent(
  associationName: string,
  preview: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_repost_personal_requested',
    icon,
    actorName: associationName,
    arg: preview,
    legacyTitle: `${associationName} demande à relayer ta publication`,
    legacyBody: preview || 'Demande de republication',
  };
}

/**
 * An association asks one the recipient may publish for to CO-ORGANISE an event (D39). `actorName`
 * is the ORGANISING association; `arg` the event's title.
 */
export function coorganiseProposedContent(
  associationName: string,
  eventTitle: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_coorganise_proposed',
    icon,
    actorName: associationName,
    arg: eventTitle,
    legacyTitle: `${associationName} propose de co-organiser un événement`,
    legacyBody: eventTitle || 'Événement à co-organiser',
  };
}

/**
 * A person asks to follow the recipient (WP-F2: every personal account is private). `actorName`
 * is the ASKER; `arg` is always empty, the body is the fixed sentence. The tap opens the request
 * inbox (`FOLLOW_REQUESTS_TARGET`, WP-F4), where the answer is given.
 */
export function followRequestContent(askerName: string, icon?: PushIcon): PushContent {
  return {
    key: 'social_follow_request',
    icon,
    actorName: askerName,
    arg: '',
    legacyTitle: `${askerName} demande à te suivre`,
    legacyBody: 'Appuie pour répondre',
  };
}

/**
 * The person the recipient asked to follow ACCEPTED (WP-F2). `actorName` is that person; `arg` is
 * always empty. A refusal has no counterpart: it tells nobody.
 */
export function followAcceptedContent(accepterName: string, icon?: PushIcon): PushContent {
  return {
    key: 'social_follow_accepted',
    icon,
    actorName: accepterName,
    arg: '',
    legacyTitle: `${accepterName} a accepté ta demande`,
    legacyBody: 'Ta demande a été acceptée',
  };
}

/**
 * It is the birthday of a person the recipient follows and whose date they may read (owner,
 * 2026-11-08, docs/wiki/birthdays.md). `actorName` is that person; `arg` is always empty - the title
 * is the whole sentence ("C'est l'anniversaire de X"), the body a fixed invitation to wish it.
 */
export function birthdayContent(celebrantName: string, icon?: PushIcon): PushContent {
  return {
    key: 'social_birthday',
    icon,
    actorName: celebrantName,
    arg: '',
    legacyTitle: `C'est l'anniversaire de ${celebrantName}`,
    legacyBody: 'Souhaite-lui un bon anniversaire',
  };
}

/**
 * A member or an association the recipient follows started a live (WP-L7, decision L10). `actorName`
 * is the BROADCASTER - the association's name for a live broadcast as one, the member's otherwise;
 * `arg` is the live's TITLE (owner, 2026-11-07), empty when it has none - the body is then the fixed
 * sentence. Both natives already read a non-empty `arg` as the body (`actorTitled` on iOS, the
 * `arg.ifEmpty` on Android), so "BDE est en live" stays the title and the live's title its body.
 */
export function liveStartedContent(
  broadcasterName: string,
  title: string,
  icon?: PushIcon
): PushContent {
  return {
    key: 'social_live_started',
    icon,
    actorName: broadcasterName,
    arg: title,
    legacyTitle: `${broadcasterName} est en live`,
    legacyBody: title || 'Appuie pour regarder',
  };
}

/**
 * Someone mentioned the recipient in a live's chat (owner, 2026-11-09). `actorName` is the person who
 * wrote the line; `arg` is the live's TITLE, empty when it has none - the body is then the fixed
 * sentence, as for `social_live_started`. Its own key rather than `social_mention`, whose fixed body
 * says "in a comment"; it takes the same `mentions` category (chat-delivery's `push-category.ts`).
 */
export function liveMentionContent(actorName: string, title: string, icon?: PushIcon): PushContent {
  return {
    key: 'social_live_mention',
    icon,
    actorName,
    arg: title,
    legacyTitle: `${actorName} t'a mentionné dans un live`,
    legacyBody: title || 'Appuie pour rejoindre le live',
  };
}

/**
 * THE THREE NOTICES A BROADCASTER GETS FROM THE STRIKE LADDER (WP-L8b, owner 2026-10-20): the 1st
 * cut (a warning, the live stopped), a SUSPENSION of the right to broadcast (the 2nd cut and later),
 * and its WITHDRAWAL by staff. Three keys and not one with a flag: the rung is a word (see the
 * calendar answers above).
 *
 * FIXED SENTENCES, NO ACTOR, NO ICON. Which moderator acted is not the broadcaster's to read (the
 * in-app row has no actor either), and the reason is a word the client translates on that row, so
 * nothing variable travels. No icon: there is no person to show, and an empty user id would be a
 * present key with nothing to fetch.
 */
export function liveCutContent(): PushContent {
  return {
    key: 'social_live_cut',
    actorName: '',
    arg: '',
    legacyTitle: 'Ton live a été interrompu',
    legacyBody: 'La modération a coupé ton live. Ceci est un avertissement.',
  };
}

/** The 2nd cut on record (and later): broadcasting is suspended. See {@link liveCutContent}. */
export function liveSuspendedContent(): PushContent {
  return {
    key: 'social_live_suspended',
    actorName: '',
    arg: '',
    legacyTitle: 'Lives suspendus',
    legacyBody:
      'Après une nouvelle coupure par la modération, tu ne peux plus lancer de live pour le moment.',
  };
}

/** Staff withdrew the right to broadcast. See {@link liveCutContent}. */
export function liveWithdrawnContent(): PushContent {
  return {
    key: 'social_live_withdrawn',
    actorName: '',
    arg: '',
    legacyTitle: 'Droit de lancer un live retiré',
    legacyBody: "La modération t'a retiré le droit de lancer un live.",
  };
}

/**
 * Staff gave the right to broadcast back (the lift of a withdrawal). See {@link liveCutContent}. A
 * running suspension is NOT lifted with it, so the sentence promises nothing while one runs.
 */
export function liveReinstatedContent(): PushContent {
  return {
    key: 'social_live_reinstated',
    actorName: '',
    arg: '',
    legacyTitle: 'Droit de lancer un live rétabli',
    legacyBody:
      "La modération t'a rendu le droit de lancer un live ; une suspension en cours reste appliquée jusqu'à sa fin.",
  };
}

/**
 * A NEW ITEM IN A GLOBAL ADMIN'S QUEUE (owner, 2026-11-18): a profile correction was asked for, or a
 * subject was reported for the first time while nothing else was pending on it. Told to every
 * global admin (`AdminQueuesService.announce`), and the bell row clears for all of them as soon as one
 * handles the item (`BELL_ROW_GATE`).
 *
 * FIXED SENTENCES, NO ACTOR, NO FRAGMENT, NO ICON - THE CONTENT-FREE RULE. Who asked, what they
 * wrote, what was reported and by whom stay on the server and in the queue; Google and Apple carry
 * the key alone (and, in `full` push mode, the legacy sentence below, which names nothing either).
 */
export function adminProfileCorrectionContent(): PushContent {
  return {
    key: 'social_admin_profile_correction',
    actorName: '',
    arg: '',
    legacyTitle: 'Demande de correction de profil',
    legacyBody: 'Une personne demande une correction de son profil.',
  };
}

/** A subject reported with nothing else pending on it. See {@link adminProfileCorrectionContent}. */
export function adminReportContent(): PushContent {
  return {
    key: 'social_admin_report',
    actorName: '',
    arg: '',
    legacyTitle: 'Nouveau signalement',
    legacyBody: 'Un contenu ou une personne a été signalé.',
  };
}

/**
 * An Alumni sign-in created an account that matches an existing one: it waits for an admin to attach
 * it. See {@link adminProfileCorrectionContent} - the same content-free rule, so no name: who the two
 * accounts are is on the duplicates page, never on a lock screen.
 */
export function adminAlumniDuplicateContent(): PushContent {
  return {
    key: 'social_admin_alumni_duplicate',
    actorName: '',
    arg: '',
    legacyTitle: 'Doublon Alumni à rattacher',
    legacyBody: 'Un compte créé par Alumni ressemble à un compte existant.',
  };
}

/**
 * An admin's merge of the reader's old account into their Alumni one completed (D48, 2026-12-26): a
 * fixed sentence, no name and no fragment - which accounts were merged is not for a lock screen. The
 * tap opens the notifications page, where the bell row says it.
 */
export function alumniMergeDoneContent(): PushContent {
  return {
    key: 'social_alumni_merge_done',
    actorName: '',
    arg: '',
    legacyTitle: 'Comptes rattachés',
    legacyBody: 'Ton ancien compte a été rattaché à ton compte Alumni.',
  };
}

/**
 * A nickname was reported in a community the reader moderates (owner, 2026-12-01). See
 * {@link adminProfileCorrectionContent} - the same content-free rule: neither the nickname, nor who
 * wears it, nor the community is on a lock screen; the row in the app says where to judge it.
 */
export function communityNicknameReportContent(): PushContent {
  return {
    key: 'social_community_nickname_report',
    actorName: '',
    arg: '',
    legacyTitle: 'Pseudo signalé',
    legacyBody: 'Un pseudo a été signalé dans une de tes communautés.',
  };
}

/**
 * THE BOOKINGS' FOUR NOTICES (WP-N, D53, Q-R2..Q-R5). Each is the actor-titled shape of a follow
 * notice: who acted names the title, and the body is `arg` (the place, see {@link PushContent}) or,
 * when it is empty - a space reached by its link only (Q-R5) - the key's fixed sentence.
 *
 * A booking was CANCELLED by someone else than the recipient: its organiser (D53), its holder
 * (Q-R2, told to the participants), or the space was deleted with it (Q-R4). `actorName` is who
 * did it - the association for an organiser of an association space.
 */
export function bookingCancelledContent(actorName: string, line: string): PushContent {
  return {
    key: 'social_booking_cancelled',
    actorName,
    arg: line,
    legacyTitle: `${actorName} a annulé une réservation`,
    legacyBody: line || "Elle n'aura pas lieu",
  };
}

/** A participant LEFT the recipient's booking (Q-R2). `actorName` is that participant. */
export function bookingWithdrawnContent(actorName: string, place: string): PushContent {
  return {
    key: 'social_booking_withdrawn',
    actorName,
    arg: place,
    legacyTitle: `${actorName} a quitté ta réservation`,
    legacyBody: place || 'Ta réservation est maintenue',
  };
}

/**
 * The recipient is IN a booking someone else made (D53): added as a participant, or the holder of a
 * booking made on their behalf (D20). `actorName` is who booked - the association for an organiser.
 */
export function bookingAddedContent(actorName: string, place: string): PushContent {
  return {
    key: 'social_booking_added',
    actorName,
    arg: place,
    legacyTitle: `${actorName} t'a inscrit à une réservation`,
    legacyBody: place || 'Retrouve-la dans Réservations',
  };
}

/**
 * A booking the recipient STAYS on was moved by someone else (owner, 2026-11-02): its holder or its
 * organiser. `arg` is the place; the client's bell row names the new time from `meta`.
 */
export function bookingChangedContent(actorName: string, place: string): PushContent {
  return {
    key: 'social_booking_changed',
    actorName,
    arg: place,
    legacyTitle: `${actorName} a modifié ta réservation`,
    legacyBody: place || 'Retrouve le nouvel horaire dans Réservations',
  };
}

/**
 * The recipient was REMOVED from a booking by someone else (owner, 2026-11-02): its holder or its
 * organiser took them off the people of a booking that still takes place.
 */
export function bookingRemovedContent(actorName: string, place: string): PushContent {
  return {
    key: 'social_booking_removed',
    actorName,
    arg: place,
    legacyTitle: `${actorName} t'a retiré d'une réservation`,
    legacyBody: place || "Tu n'en fais plus partie",
  };
}

/**
 * A NEW BOOKING TOLD TO THE MANAGERS WHO ASKED FOR IT (owner, 2026-12-13, docs/wiki/decisions/
 * 2026-12-13/a-new-booking-can-notify-its-managers.md). `actorName` is the BOOKER, so the title
 * reads "<name> a fait une reservation" and the body is `line`: the place and the slot's start on
 * the space's clock, locale-neutral as the reminder's line (`bookingNewLine`).
 */
export function bookingNewContent(actorName: string, line: string): PushContent {
  return {
    key: 'social_booking_new',
    actorName,
    arg: line,
    legacyTitle: `${actorName} a fait une réservation`,
    legacyBody: line || 'Retrouve-la dans Réservations',
  };
}

/**
 * THE NEUTRAL "NEW ACTIVITY" OF A REFERENT (owner, 2026-12-19, docs/wiki/vss-referents-space.md).
 * Nobody is named and nothing is said of the matter: the title is the two words and the body asks to
 * open the app, the same fixed sentences on every device. NO WORD OF THE SUBJECT travels - not in the
 * key, the text, the arg, nor (see `ACTIVITY_TARGET` in push-target) in the link - because a lock
 * screen, FCM and APNs all see the payload.
 */
export function quietActivityContent(): PushContent {
  return {
    key: 'social_quiet_activity',
    actorName: '',
    arg: '',
    legacyTitle: 'Nouvelle activité',
    legacyBody: "Ouvre l'app pour la voir.",
  };
}

/**
 * MIGALLERY HAS NEW PHOTOS OF THE READER (N1, docs/wiki/migallery-notices.md). A FIXED sentence, in the
 * same class as {@link quietActivityContent}: no actor, no count, no fragment, because a lock screen,
 * FCM and APNs all see the payload and it names nobody's photo. The counts MiGallery sends are validated
 * and never stored or logged per person; the tap target names no album or photo.
 */
export function galleryNewPhotosContent(): PushContent {
  return {
    key: 'social_gallery_new_photos',
    actorName: '',
    arg: '',
    legacyTitle: 'Nouvelles photos de toi',
    legacyBody: 'Ouvre Canari pour les retrouver sur MiGallery.',
  };
}

/**
 * The REMINDER before a slot (D53, Q-R1). Nobody acted: no actor, a fixed title. `arg` is the place
 * and the start time, or the time alone on a link-only space (Q-R5).
 */
export function bookingReminderContent(line: string): PushContent {
  return {
    key: 'social_booking_reminder',
    actorName: '',
    arg: line,
    legacyTitle: 'Rappel de réservation',
    legacyBody: line || 'Ta réservation commence bientôt',
  };
}

/**
 * AN ASSOCIATION THE READER FOLLOWS OPENED A BOOKING SPACE (engagement WP-4, decision 5d): its
 * window opened, or it was created bookable at once. `actorName` is the ASSOCIATION; `arg` is the
 * space's name, empty for a space reached by its link only (Q-R5), and the fixed sentence then.
 */
export function bookingOpenContent(associationName: string, place: string): PushContent {
  return {
    key: 'social_booking_open',
    actorName: associationName,
    arg: place,
    legacyTitle: `${associationName} ouvre les réservations`,
    legacyBody: place || 'Retrouve-les dans Réservations',
  };
}

/**
 * THE REMINDER BEFORE AN EVENT THE READER JOINED (owner, 2026-12-24, docs/wiki/event-participation.md).
 * Nobody acted: no actor, a fixed title. `arg` is the event's title and its start (`eventReminderLine`).
 */
export function eventReminderContent(line: string): PushContent {
  return {
    key: 'social_event_reminder',
    actorName: '',
    arg: line,
    legacyTitle: "Rappel d'événement",
    legacyBody: line || 'Un événement auquel tu participes commence bientôt',
  };
}

/**
 * AN ASSOCIATION THE READER FOLLOWS PUBLISHED AN EVENT on the agenda (engagement WP-4, decision 5d):
 * an event with no registration form "opens" when it is validated - one with a form opens with its
 * form. `actorName` is the ASSOCIATION; `arg` is the event's title.
 */
export function eventOpenContent(associationName: string, title: string): PushContent {
  return {
    key: 'social_event_open',
    actorName: associationName,
    arg: title,
    legacyTitle: `${associationName} publie un événement`,
    legacyBody: title || "Retrouve-le dans l'agenda",
  };
}
