import { FormsService } from './forms.service';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * EVERY FORM READ THAT RETURNS ANSWERS, A RESPONDENT'S IDENTITY OR AN EXPORT IS THE ANSWERS-READER
 * GATE'S (owner, 2026-12-24): the form's own managers, never the platform admin nor the parent
 * BDE's super-admin unless seated. The two earlier tests pinned only the routes already decorated, so
 * a NEW open read passed unnoticed (`pending-cash` did). This enumerates the GET routes of the
 * controller by their path and fails on any answer-bearing one whose handler (or the service method
 * it delegates to) does not ask `assertFormAnswersReader`.
 */
const controller = readFileSync(join(__dirname, 'forms.controller.ts'), 'utf8');
const service = readFileSync(join(__dirname, 'forms.service.ts'), 'utf8');

/** `@Get('<path>')` followed by the handler name and its body, up to the next decorator block. */
function getRoutes(): { path: string; name: string; body: string }[] {
  const out: { path: string; name: string; body: string }[] = [];
  const re = /@Get\(([^)]*)\)\s*\n\s*(?:async\s+)?(\w+)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(controller))) {
    const start = m.index;
    const next = controller.indexOf('\n  @', start + m[0].length);
    const end = next === -1 ? controller.length : next;
    out.push({ path: m[1].replace(/['"]/g, ''), name: m[2], body: controller.slice(start, end) });
  }
  return out;
}

/** The text of `async name(` in the service, up to the next top-level method. */
function serviceMethod(name: string): string {
  const at = service.indexOf(`  async ${name}(`);
  if (at === -1) return '';
  const next = service.indexOf('\n  async ', at + 10);
  return service.slice(at, next === -1 ? service.length : next);
}

/** Paths that carry answers, identity or an export, and the reason the rest are not. */
const ANSWER_BEARING = /submissions|respondents|results|export|files\//;
/** Answer-bearing by path but judged by another rule, each with its reason. */
const OTHER_GATE: Record<string, string> = {
  // The submitter's OWN row, or a manager of the form: `assertSubmissionAccess`.
  'submissions/:submissionId': 'assertSubmissionAccess',
};

describe('forms: the answer-bearing reads ask the answers-reader gate', () => {
  const routes = getRoutes();

  it('finds the routes it claims to police', () => {
    const paths = routes.map((r) => r.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        ':id/submissions',
        ':id/submissions/pending-cash',
        ':id/respondents',
        ':id/results',
        ':id/export',
        ':id/files/:fileId',
      ])
    );
  });

  it.each(routes.filter((r) => ANSWER_BEARING.test(r.path)).map((r) => [r.path, r] as const))(
    '%s asks assertFormAnswersReader, here or in the service method it calls',
    (path, route) => {
      const other = OTHER_GATE[path];
      const delegated = /this\.service\.(\w+)\(/.exec(route.body)?.[1];
      const text = route.body + (delegated ? serviceMethod(delegated) : '');
      expect(text).toContain(other ?? 'assertFormAnswersReader');
    }
  );
});

describe('forms: a draft and its creator are read INSIDE the form (owner, 2026-12-24)', () => {
  const managesFormHere = (
    FormsService.prototype as unknown as Record<
      string,
      (this: unknown, form: unknown, viewer: unknown) => Promise<boolean>
    >
  ).managesFormHere;
  // The real `mayAct` grants the platform admin nothing without a seat: an unseated admin is false.
  const fake = (seated: boolean) => ({ mayActFor: () => Promise.resolve(seated) });
  const form = { associationId: 'asso-1', ownerId: 'creator' };
  const admin = { userId: 'admin', isGlobalAdmin: true };

  it('an unseated platform admin does not read the draft nor its creator; a seated one does', async () => {
    expect(await managesFormHere.call(fake(false), form, admin)).toBe(false);
    expect(await managesFormHere.call(fake(true), form, admin)).toBe(true);
  });
});
