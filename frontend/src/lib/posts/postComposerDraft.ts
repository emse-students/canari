import { intlLocale } from '$lib/utils/intlLocale';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { getSavedUserId } from '$lib/stores/user';
import { emptyPollOptions, newPollOption, type PollDraftOption } from './pollDraft';
import { reachDraftFrom, type InstitutionReachDraft } from './institutionReach';
import { loadComposerMedia, saveComposerMedia } from './composerMediaStore';

/**
 * Sentinel value of `selectedAssociationId`/`PostComposerDraft.selectedAssociationId` meaning "post
 * anonymously" - one more entry in the same "which identity publishes this" choice as a real
 * association's UUID, never a value a real association id can equal.
 */
export const ANONYMOUS_POST_IDENTITY = '__anonymous__';

/** Full composer state saved while creating a post (the media are copied by `composerMediaStore.ts`). */
export interface PostComposerDraft {
  version: 1;
  markdown: string;
  imageCaptions: string[];
  includePoll: boolean;
  pollQuestion: string;
  /**
   * One entry per option row, blanks included.
   *
   * This was `pollOptionsRaw`, a single newline-separated string, until 2026-09-23 - see
   * `pollDraft.ts` for what that cost a reader. A draft written before that day is migrated on
   * read rather than discarded, which is why there is no `version: 2`: the shape is still one
   * object of scalars and arrays, and a reader mid-post must not lose it to a deploy.
   */
  pollOptions: PollDraftOption[];
  pollMultipleChoice: boolean;
  /** How many options one voter may pick, or `null` for no limit. */
  pollMaxSelections: number | null;
  /** `datetime-local` value at which the poll closes, or `''`. */
  pollEndsAt: string;
  includeForm: boolean;
  selectedFormId: string;
  scheduledAt: string;
  selectedAssociationId: string;
  selectedLinkedCalendarEventId: string;
  /**
   * "Entre étudiants" was switched on (owner, 2026-11-04). Optional and written only when ON: OFF is
   * the default, so a draft from before the switch, or one that never touched it, reads as OFF.
   */
  studentsOnly?: boolean;
  /**
   * The reach an institution was choosing (owner, 2026-11-10), written only once something was
   * chosen: a draft without it restores with nothing ticked, which is the reach's only start.
   */
  reach?: InstitutionReachDraft;
}

/**
 * The key the draft lived under until it became account-owned (2026-10-06): ONE per device, so a
 * second account opening the composer read the first one's text. An unkeyed value belongs to
 * nobody provable, so it is dropped, never adopted - see `dropUnownedDrafts`.
 */
const UNOWNED_DRAFT_KEY = 'canari_post_composer_draft';
/** Legacy markdown-only key, also unowned: dropped with the other one. */
const LEGACY_MARKDOWN_DRAFT_KEY = 'canari_post_draft';

/** The storage key of ONE account's draft: the draft is owned by the user id, not by the device. */
export function postComposerDraftKey(userId: string): string {
  return ACCOUNT_KEY.postComposerDraft(userId);
}

/**
 * Removes the two device-global keys a draft used to live under. Run on every access, so the
 * first composer open after the upgrade sheds them whichever account opens it.
 */
function dropUnownedDrafts(): void {
  for (const key of [UNOWNED_DRAFT_KEY, LEGACY_MARKDOWN_DRAFT_KEY]) {
    if (localStorage.getItem(key) === null) continue;
    console.log(
      `[POST_COMPOSER] dropping unowned device-global draft (${key}) - no provable author`
    );
    localStorage.removeItem(key);
  }
}

/** The signed-in account's draft key, or `null` (and a log) when nobody is signed in. */
function ownedDraftKey(action: string): string | null {
  const userId = getSavedUserId();
  if (!userId) {
    console.log(`[POST_COMPOSER] ${action}: no signed-in account - draft untouched`);
    return null;
  }
  return postComposerDraftKey(userId);
}

export const POST_NEW_FORM_ID_KEY = 'canari_post_new_form_id';

/** URL to create a form and return to the post composer with it attached. */
export function buildCreateFormHref(returnTo = '/posts'): string {
  const params = new URLSearchParams({ returnTo, attach: 'form' });
  return `/forms/create?${params.toString()}`;
}

export function savePostComposerDraft(draft: PostComposerDraft): void {
  if (typeof localStorage === 'undefined') return;
  dropUnownedDrafts();
  const key = ownedDraftKey('save');
  if (key) localStorage.setItem(key, JSON.stringify(draft));
}

export function loadPostComposerDraft(): PostComposerDraft | null {
  if (typeof localStorage === 'undefined') return null;
  dropUnownedDrafts();
  const key = ownedDraftKey('load');
  if (!key) return null;
  const raw = localStorage.getItem(key);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as PostComposerDraft & Record<string, unknown>;
      if (parsed?.version === 1) {
        let selectedAssociationId =
          typeof parsed.selectedAssociationId === 'string' ? parsed.selectedAssociationId : '';
        // A draft saved while the options were one newline-separated string (before 2026-09-23)
        // still restores, split on the separator that was structural at the time. An id is minted
        // for each restored row: the draft is a poll that has never been saved, so no vote can be
        // attached to any of them yet.
        const pollOptions = Array.isArray(parsed.pollOptions)
          ? parsed.pollOptions.map(readDraftOption)
          : typeof parsed.pollOptionsRaw === 'string'
            ? parsed.pollOptionsRaw.split('\n').map((label) => newPollOption(label))
            : emptyPollOptions();
        // A draft saved before "Anonyme" became an identity option (2026-09-17) carried its own
        // boolean instead - fold it into the same field so an old draft still restores correctly.
        if (!selectedAssociationId && parsed.anonymous === true) {
          selectedAssociationId = ANONYMOUS_POST_IDENTITY;
        }
        const draft = withoutAbandonedAttachments({
          version: 1,
          markdown: typeof parsed.markdown === 'string' ? parsed.markdown : '',
          imageCaptions: Array.isArray(parsed.imageCaptions)
            ? parsed.imageCaptions.map(String)
            : [],
          includePoll: !!parsed.includePoll,
          pollQuestion: typeof parsed.pollQuestion === 'string' ? parsed.pollQuestion : '',
          pollOptions,
          pollMultipleChoice: !!parsed.pollMultipleChoice,
          pollMaxSelections:
            typeof parsed.pollMaxSelections === 'number' ? parsed.pollMaxSelections : null,
          pollEndsAt: typeof parsed.pollEndsAt === 'string' ? parsed.pollEndsAt : '',
          includeForm: !!parsed.includeForm,
          selectedFormId: typeof parsed.selectedFormId === 'string' ? parsed.selectedFormId : '',
          scheduledAt: typeof parsed.scheduledAt === 'string' ? parsed.scheduledAt : '',
          selectedAssociationId,
          selectedLinkedCalendarEventId:
            typeof parsed.selectedLinkedCalendarEventId === 'string'
              ? parsed.selectedLinkedCalendarEventId
              : '',
          ...(parsed.studentsOnly === true ? { studentsOnly: true } : {}),
          ...(parsed.reach !== undefined ? { reach: reachDraftFrom(parsed.reach) } : {}),
        });
        if (isPostComposerDraftWorthKeeping(draft)) return draft;
        console.log('[POST_COMPOSER] stored draft held only abandoned attachments - not restored');
        return null;
      }
    } catch (e) {
      console.warn('[POST_COMPOSER] stored draft is unreadable - not restored', e);
    }
  }
  return null;
}

/**
 * The draft without the attachment toggles that hold nothing.
 *
 * A toggle is part of the draft, so one switched on and abandoned used to come back SILENTLY at the
 * next composer open - and a form toggle on an account with no form at all can never be satisfied,
 * so it refused every publish until the reader found and closed a card they did not remember
 * opening (the 2026-09-23 report, docs/wiki/frontend/modules/posts.md). An attachment is restored
 * when the reader put something IN it: a poll with a question or an option, a form with a choice.
 */
export function withoutAbandonedAttachments(draft: PostComposerDraft): PostComposerDraft {
  const pollHasContent =
    draft.pollQuestion.trim().length > 0 ||
    draft.pollOptions.some((option) => option.label.trim().length > 0);
  return {
    ...draft,
    includePoll: draft.includePoll && pollHasContent,
    includeForm: draft.includeForm && draft.selectedFormId.length > 0,
  };
}

/**
 * Whether a draft holds anything worth saving or restoring - the ONE spelling of that rule, for
 * the composer's auto-save and for the restore alike.
 */
export function isPostComposerDraftWorthKeeping(draft: PostComposerDraft): boolean {
  return draft.markdown.trim().length > 0 || draft.includePoll || draft.includeForm;
}

/**
 * The media picked in the composer, held IN MEMORY while it is closed (the text draft's twin), and
 * copied to the device (`composerMediaStore.ts`) so a killed app or a reload brings them back too.
 *
 * The composer keeps unsent text as a draft that survives closing it (`savePostComposerDraft`), and
 * nothing asks before a close. Its media did not follow: Back closed the composer holding a video
 * just filmed with the in-app camera, with no question, and the video was gone at the next open (Mi
 * 9T, v1.2.9-alpha.1). Media follow the text's rule now - kept, not asked about. Memory serves a
 * close; the device copy (bounded in size, best effort, logged) serves a kill or a reload. Owned by
 * the account like the text draft, so a second account never opens the first one's media.
 */
let heldMedia: { userId: string; files: File[] } | null = null;

/** Accounts whose device copy this realm has read: only after that may an empty list delete it. */
const durableRead = new Set<string>();

/**
 * The device copy's writes in ONE chain, so the last pick is the last write: two overlapping writes
 * of an effect that fires on every change could otherwise land out of order.
 */
let durableChain: Promise<unknown> = Promise.resolve();

function chainDurable<T>(job: () => Promise<T>): Promise<T> {
  const next = durableChain.then(job, job);
  durableChain = next.catch((e: unknown) => {
    // The jobs never reject (the store logs); a throw here would otherwise poison every later write.
    console.warn('[POST_COMPOSER] a device copy job threw - the chain goes on', e);
  });
  return next;
}

/** Holds the composer's current media for the signed-in account (an empty list forgets them). */
export function holdPostComposerMedia(files: readonly File[]): void {
  const userId = getSavedUserId();
  if (!userId || files.length === 0) {
    heldMedia = null;
    // An empty list BEFORE the device copy was read is just a composer that has not restored yet:
    // it must not delete what it is about to restore.
    if (userId && durableRead.has(userId)) {
      void chainDurable(() => saveComposerMedia(userId, []));
    }
    return;
  }
  const snapshot = [...files];
  heldMedia = { userId, files: snapshot };
  void chainDurable(() => saveComposerMedia(userId, snapshot));
}

/**
 * Drops the held media at sign-out: the files are the leaving account's, and nothing of theirs stays
 * in memory for the next one (the account check in {@link heldPostComposerMedia} would hide them, but
 * hidden is not gone). The device copy is erased by `eraseComposerMedia` on the same sign-out.
 */
export function forgetPostComposerMedia(): void {
  if (heldMedia)
    console.log(`[POST_COMPOSER] sign-out: ${heldMedia.files.length} held media dropped`);
  heldMedia = null;
  durableRead.clear();
}

/** The media held for the signed-in account, or an empty list. */
export function heldPostComposerMedia(): File[] {
  const userId = getSavedUserId();
  if (!heldMedia || heldMedia.userId !== userId) return [];
  return [...heldMedia.files];
}

/** Why a restore of the device copy was not applied (logged, and what the tests assert on). */
export type ComposerMediaRestoreBlock = 'picked' | 'publishing' | 'destroyed';

/**
 * Brings the device copy of the composer's media back into a composer opened with none in memory (a
 * cold start), by handing the files to `apply` - SYNCHRONOUSLY after the guards are checked, so no
 * await sits between the check and the assignment.
 *
 * `blocked` says whether the composer may take them NOW: `picked` (the member chose media since, and
 * an older copy never overwrites a newer pick), `publishing` (the post is being handed to the queue;
 * the copy is not in it) or `destroyed` (the composer is gone: nothing may make object URLs for it).
 *
 * THE COPY IS ONLY EVER DELETED BY AN EMPTY LIST AFTER IT WAS READ AND SETTLED. A failed read
 * (`null`) settles nothing, and neither does a restore refused for `publishing` or `destroyed` with
 * files waiting: the publish's `holdPostComposerMedia([])` must not delete media that never took part
 * in it, and the next composer restores them.
 *
 * @returns whether `apply` was called.
 */
export async function restorePostComposerMedia(
  blocked: () => ComposerMediaRestoreBlock | null,
  apply: (files: File[]) => void
): Promise<boolean> {
  const userId = getSavedUserId();
  if (!userId) return false;
  const copy = await chainDurable(() => loadComposerMedia(userId));
  if (copy === null) {
    // The store already warned (once); expected where there is no IndexedDB, so not a second warning.
    console.log('[POST_COMPOSER] device copy could not be read - it is left untouched');
    return false;
  }
  const block = copy.length > 0 ? blocked() : null;
  if (block === 'publishing' || block === 'destroyed') {
    console.log(
      `[POST_COMPOSER] device copy of ${copy.length} media kept for the next open (${block})`
    );
    return false;
  }
  durableRead.add(userId);
  if (copy.length === 0) return false;
  if (block === 'picked') {
    console.log('[POST_COMPOSER] device copy ignored: the member picked media meanwhile');
    return false;
  }
  console.log(`[POST_COMPOSER] device copy read: ${copy.length} media restored`);
  apply(copy);
  return true;
}

export function clearPostComposerDraft(): void {
  if (typeof localStorage === 'undefined') return;
  dropUnownedDrafts();
  const key = ownedDraftKey('clear');
  if (key) localStorage.removeItem(key);
}

export function emptyPostComposerDraft(markdown = ''): PostComposerDraft {
  return {
    version: 1,
    markdown,
    imageCaptions: [],
    includePoll: false,
    pollQuestion: '',
    pollOptions: emptyPollOptions(),
    pollMultipleChoice: false,
    pollMaxSelections: null,
    pollEndsAt: '',
    includeForm: false,
    selectedFormId: '',
    scheduledAt: '',
    selectedAssociationId: '',
    selectedLinkedCalendarEventId: '',
  };
}

/** One persisted option row, whatever shape the draft that holds it was written in. */
function readDraftOption(raw: unknown): PollDraftOption {
  if (raw && typeof raw === 'object') {
    const { id, label } = raw as Partial<PollDraftOption>;
    return {
      id: typeof id === 'string' && id ? id : crypto.randomUUID(),
      label: String(label ?? ''),
    };
  }
  return newPollOption(String(raw ?? ''));
}

/** ISO string if form is not open yet; null if open or no schedule. */
export function formOpensAtIso(opensAt?: string | null): string | null {
  if (!opensAt) return null;
  const t = new Date(opensAt).getTime();
  if (Number.isNaN(t) || t <= Date.now()) return null;
  return new Date(opensAt).toISOString();
}

export function formatFormOpensAt(opensAt: string): string {
  return new Date(opensAt).toLocaleString(intlLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** The composer fields a CanaReel cannot carry (the server's `assertCreateKindShape` refuses each). */
export interface ReelRefusedFields {
  scheduledAt: string;
  includePoll: boolean;
  includeForm: boolean;
  linkedCalendarEventId: string;
}

/**
 * Whether a video filmed with the new-post composer's camera may become a CanaReel (user,
 * 2026-10-19: one camera, one behaviour). NOT when the member set a schedule, a poll, a form or a
 * linked event: a reel can honour none of them, so the video keeps the camera's old outcome and is
 * attached to the post that can (review of #2124).
 */
export function composerAllowsReel(fields: ReelRefusedFields): boolean {
  return (
    !fields.scheduledAt &&
    !fields.includePoll &&
    !fields.includeForm &&
    !fields.linkedCalendarEventId.trim()
  );
}
