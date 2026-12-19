/**
 * WHAT IS SEALED, as text: the report's answers, and a message. Versioned, because a reader may be older
 * than a writer: an unknown version reads as "update the app", never as an empty message.
 */
import type { Selections } from '$lib/forms/fillAnswers';

const VERSION = 1;

/** The longest message. */
export const MESSAGE_MAX_LENGTH = 4000;

/**
 * Who filed the report, when they chose to say it: the signature is by their Canari device, over
 * this very dossier (`identity_bytes` in the core).
 */
export interface ReportIdentity {
  account: string;
  device: string;
  signature: string;
}

export interface Report {
  answers: Selections;
  identity?: ReportIdentity;
}

/**
 * A referent's check of the report's identity signature, kept in the log: the published key that
 * verified it, or null when the device had keys and none did. It travels as a message, so the server
 * cannot tell an identified report from an anonymous one by what its referents write.
 */
export interface IdentityCheck {
  account: string;
  device: string;
  key: string | null;
}

export const encodeReport = (report: Report): string => JSON.stringify({ v: VERSION, ...report });
export const encodeMessage = (text: string): string => JSON.stringify({ v: VERSION, text });
export const encodeCheck = (check: IdentityCheck): string => JSON.stringify({ v: VERSION, check });

function fieldsOf(sealed: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(sealed);
    const known = typeof value === 'object' && value !== null && 'v' in value;
    return known && value.v === VERSION ? (value as unknown as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A report as it was sealed, or null when this build cannot read it. */
export function decodeReport(sealed: string): Report | null {
  const fields = fieldsOf(sealed);
  const answers = fields?.answers;
  if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) return null;
  return {
    answers,
    ...(fields?.identity ? { identity: fields.identity as ReportIdentity } : {}),
  };
}

/** What a message entry holds: words for the talk, or a referent's check of the identity. */
export type Said = { kind: 'text'; text: string } | { kind: 'check'; check: IdentityCheck };

/** A message as it was sealed, or null when this build cannot read it. */
export function decodeMessage(sealed: string): Said | null {
  const fields = fieldsOf(sealed);
  if (typeof fields?.text === 'string') return { kind: 'text', text: fields.text };
  const check = fields?.check as Partial<IdentityCheck> | undefined;
  const isCheck =
    typeof check === 'object' &&
    check !== null &&
    typeof check.account === 'string' &&
    typeof check.device === 'string' &&
    (typeof check.key === 'string' || check.key === null);
  return isCheck ? { kind: 'check', check: check as IdentityCheck } : null;
}
