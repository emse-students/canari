import { createLastAnswerCache } from '$lib/localCopies/lastAnswerCache';
import { readThroughCopy, type CopiedRead } from '$lib/localCopies/readThroughCopy';
import { getForm, getForms, type Form } from '$lib/forms/api';
import { formWindowState, type FormWindowState } from '$lib/forms/formWindow';

/** Forms opened to fill or edit, newest first: the screens a member returns to. */
const FORM_SLOT = 'copy:form';
const MAX_FORMS = 12;
/** The manager's list: one answer under one key. */
const FORMS_LIST_SLOT = 'copy:forms-list';
const FORMS_LIST_KEY = 'all';

const isForm = (v: unknown): v is Form =>
  !!v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string';

const formCache = createLastAnswerCache<Form>({
  slot: FORM_SLOT,
  max: MAX_FORMS,
  parse: (v) => (isForm(v) ? v : null),
});

const listCache = createLastAnswerCache<Form[]>({
  slot: FORMS_LIST_SLOT,
  max: 1,
  parse: (v) => (Array.isArray(v) && v.every(isForm) ? (v as Form[]) : null),
});

/** The caller's forms, or the device's last list when the server cannot be reached at all. */
export function readFormsList(): Promise<CopiedRead<Form[]>> {
  return readThroughCopy(listCache, 'FORMS-COPY', FORMS_LIST_KEY, getForms);
}

/**
 * One form to fill: the server's, or the saved copy of the questions when it cannot be reached.
 * A copy is for READING the questions: the send still needs the server (seats, price, waitlist).
 */
export function readFormCopied(id: string): Promise<CopiedRead<Form>> {
  return readThroughCopy(formCache, 'FORMS-COPY', id, () => getForm(id));
}

/**
 * The window of a form drawn from the copy: a close the server recorded stays closed, and the dates are
 * judged on the device now (the copy's own `windowState` was true when it was saved, not today). Only a
 * DRAWING state: the send is gated offline and the server decides it.
 */
export function copiedWindowState(form: Form): FormWindowState {
  if (form.windowState === 'closed') return 'closed';
  return formWindowState({ opensAt: form.opensAt, closedAt: form.closedAt });
}
