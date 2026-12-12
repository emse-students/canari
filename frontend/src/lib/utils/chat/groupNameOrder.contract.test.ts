import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Conversation } from '$lib/types';
import { applyNameStatement, applyRenameFrame, groupNameSupersedes } from './groupName';

/**
 * The client's half of `libs/contracts/group-name-order.cases.json`, whose other half is Rust's
 * `name_supersedes` (the push decrypt teaching the native names copy while the app is closed). The
 * two must order two names identically.
 */

const ROOT = join(__dirname, '..', '..', '..', '..', '..');

interface Standing {
  at: number;
  statement: boolean;
  renameAt?: number;
}
interface Case {
  why: string;
  next: { name: string; standing: Standing };
  held: { name: string; standing: Standing | null };
  supersedes: boolean;
}

interface Reading {
  why: string;
  event: 'groupRenamed' | 'groupNamed';
  data: { newName?: string; name?: string; answers?: string; renameAt?: number };
  sentAt: number;
  serverAt: number;
  outcome: string;
}

const CONTRACT = JSON.parse(
  readFileSync(join(ROOT, 'libs', 'contracts', 'group-name-order.cases.json'), 'utf8')
) as { cases: Case[]; readings: Reading[] };
const CASES = CONTRACT.cases;

describe('group name order, shared contract', () => {
  it('has cases', () => {
    expect(CASES.length).toBeGreaterThan(0);
  });
  for (const c of CASES) {
    it(c.why, () => {
      const { standing: n } = c.next;
      const h = c.held.standing;
      const next = {
        name: c.next.name,
        at: n.at,
        ...(n.statement ? { statement: true as const } : {}),
        ...(n.renameAt === undefined ? {} : { renameAt: n.renameAt }),
      };
      const held = {
        name: c.held.name,
        ...(h
          ? {
              nameAt: h.at,
              ...(h.statement ? { nameFromStatement: true as const } : {}),
              ...(h.renameAt === undefined ? {} : { nameRenameAt: h.renameAt }),
            }
          : {}),
      };
      expect(groupNameSupersedes(next, held)).toBe(c.supersedes);
    });
  }
});

describe('group name frame readings, shared contract', () => {
  it('has readings', () => {
    expect(CONTRACT.readings.length).toBeGreaterThan(0);
  });
  for (const r of CONTRACT.readings) {
    it(r.why, () => {
      const row = { id: 'g', name: '', conversationType: 'group' } as unknown as Conversation;
      const result =
        r.event === 'groupRenamed'
          ? applyRenameFrame(row, r.data.newName, r.serverAt, r.sentAt, 'someone')
          : applyNameStatement(
              row,
              r.data.name,
              r.serverAt,
              r.sentAt,
              typeof r.data.answers === 'string' ? { renameAt: r.data.renameAt } : undefined
            );
      const got = 'row' in result ? 'kept' : 'refused' in result ? result.refused : 'skipped';
      expect(got).toBe(r.outcome);
    });
  }
});
