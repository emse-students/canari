import { apiFetch } from '$lib/utils/apiFetch';
import { socialUrl } from '$lib/utils/apiUrl';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';
import { prepareQuestionImage } from '$lib/forms/questionImage';
import { assertWithinRequestBudget } from '$lib/utils/mediaRequestLimits';
import type { QuestionDraft } from './draft';

/** A quiz as the list shows it. */
export interface QuizSummary {
  id: string;
  title: string;
  description: string | null;
  defaultTimeLimitSec: number;
  revision: number;
  associationId: string | null;
  ownerId: string;
  questionCount: number;
  createdAt: string;
  updatedAt: string;
}

/** A quiz with its questions, as the editor opens it. */
export interface QuizDetail extends QuizSummary {
  questions: QuestionDraft[];
}

/** What a save sends: `revision` only when editing, `associationId` only when creating. */
export interface QuizSave {
  title: string;
  description: string | null;
  defaultTimeLimitSec: number;
  questions: QuestionDraft[];
  associationId?: string;
  revision?: number;
}

function base(): string {
  const origin = socialUrl();
  return origin ? `${origin}/api/canaquiz` : '/api/canaquiz';
}

/** The settled answer about the switch, kept for the session (a refusal is never stored here). */
let availability: boolean | null = null;

/** Forgets the memoized switch answer: specs only. */
export function resetCanaquizAvailability(): void {
  availability = null;
}

/**
 * Whether CanaQuiz is open on this estate. A `404` is the answer of the deploy lock (the routes do
 * not exist there), so it is `false` and the screen draws "not available" - never an error. Any other
 * refusal throws: a `500` is not an answer about the switch, so it is NOT memoized and the next
 * call asks again. A settled answer (open or locked) is asked once per session: the switch cannot
 * change under a running client, and the Menu asks on every open.
 */
export async function isCanaquizAvailable(): Promise<boolean> {
  if (availability !== null) return availability;
  Log.d('CANAQUIZ', 'asking whether CanaQuiz is open on this estate');
  const res = await apiFetch(`${base()}/status`);
  if (res.status === 404) {
    Log.d('CANAQUIZ', 'not available on this estate (404), remembered for this session');
    availability = false;
    return false;
  }
  if (!res.ok) throw await refusalFromResponse(res, 'CanaQuiz status failed');
  availability = true;
  return true;
}

/** The caller's quizzes: their own and those of the associations they manage. */
export async function listQuizzes(): Promise<QuizSummary[]> {
  Log.d('CANAQUIZ', 'listing my quizzes');
  const res = await apiFetch(`${base()}/quizzes`);
  if (!res.ok) throw await refusalFromResponse(res, 'Listing quizzes failed');
  return res.json();
}

/** One quiz with its questions. */
export async function getQuiz(id: string): Promise<QuizDetail> {
  Log.d('CANAQUIZ', `reading quiz ${id.slice(0, 8)}`);
  const res = await apiFetch(`${base()}/quizzes/${encodeURIComponent(id)}`);
  if (!res.ok) throw await refusalFromResponse(res, 'Reading a quiz failed');
  return res.json();
}

/** Creates a quiz; the answer is the saved quiz with its questions. */
export async function createQuiz(save: QuizSave): Promise<QuizDetail> {
  Log.d('CANAQUIZ', `creating a quiz of ${save.questions.length} questions`);
  const res = await apiFetch(`${base()}/quizzes`, { method: 'POST', body: JSON.stringify(save) });
  if (!res.ok) throw await refusalFromResponse(res, 'Creating a quiz failed');
  return res.json();
}

/** Saves an edit on the revision the editor was opened on; a `409` means someone saved first. */
export async function updateQuiz(id: string, save: QuizSave): Promise<QuizDetail> {
  Log.d('CANAQUIZ', `saving quiz ${id.slice(0, 8)} on revision ${String(save.revision)}`);
  const res = await apiFetch(`${base()}/quizzes/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(save),
  });
  if (!res.ok) throw await refusalFromResponse(res, 'Saving a quiz failed');
  return res.json();
}

/** Retires a quiz. */
export async function deleteQuiz(id: string): Promise<void> {
  Log.d('CANAQUIZ', `deleting quiz ${id.slice(0, 8)}`);
  const res = await apiFetch(`${base()}/quizzes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw await refusalFromResponse(res, 'Deleting a quiz failed');
}

/**
 * Uploads the image of a question, resized with the post preset first (`prepareQuestionImage`, the
 * same one a form question's image and a post photo use). `quizId` null: the quiz is not created yet
 * (the create page) - the server records the image as the caller's and the first save binds it.
 * Only someone who may rewrite the quiz uploads for it. Returns `{ imageUrl }`, the one value the
 * question may store in its config.
 */
export async function uploadQuizImage(
  quizId: string | null,
  file: File
): Promise<{ imageUrl: string }> {
  Log.d(
    'CANAQUIZ',
    `uploading a question image for ${quizId ? `quiz ${quizId.slice(0, 8)}` : 'a new quiz'}`
  );
  const prepared = await prepareQuestionImage(file);
  const fd = new FormData();
  fd.append('file', prepared);
  assertWithinRequestBudget(fd);
  const route = quizId === null ? 'image' : `${encodeURIComponent(quizId)}/image`;
  const res = await apiFetch(`${base()}/quizzes/${route}`, { method: 'POST', body: fd });
  if (!res.ok) throw await refusalFromResponse(res, 'Uploading a question image failed');
  return res.json();
}
