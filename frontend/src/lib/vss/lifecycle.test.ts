/** The wording of the life cycle, in the language the tests run in: what each side is told. */
import { describe, expect, it } from 'vitest';
import {
  eraseText,
  lifeLines,
  lifeText,
  onlyMessages,
  stateText,
  weekLabel,
  type CaseView,
  type LifeLine,
} from './lifecycle';
import { encodeMessage } from './content';

const view = (over: Partial<CaseView> = {}): CaseView => ({
  state: 'received',
  by: null,
  years: null,
  erasePending: false,
  consentOpen: false,
  life: [],
  ...over,
});
const nameOf = (account: string) => `name-${account}`;

describe('onlyMessages', () => {
  it('keeps messages, and a text that carries no kind', () => {
    const texts = [
      { seq: 1, kind: 'message' },
      { seq: 2, kind: 'consent' },
      { seq: 3, kind: 'export' },
      { seq: 4 },
    ];
    expect(onlyMessages(texts).map((t) => t.seq)).toEqual([1, 4]);
  });
});

describe('lifeLines', () => {
  it('says what a consent covers from its own sealed text, and nothing else', () => {
    const lines = lifeLines(
      view({
        life: [
          { seq: 3, account: null, kind: 'consent', years: null },
          { seq: 4, account: 'ana', kind: 'close', years: 5 },
        ],
      }),
      [{ seq: 3, account: null, kind: 'consent', text: encodeMessage('un PDF') }]
    );
    expect(lines.map((l) => [l.seq, l.event, l.years, l.text])).toEqual([
      [3, 'consent', null, 'un PDF'],
      [4, 'close', 5, null],
    ]);
  });
});

describe('lifeText', () => {
  const line = (event: LifeLine['event'], account: string | null = 'ana'): LifeLine => ({
    kind: 'life',
    seq: 1,
    account,
    event,
    years: 6,
    text: 'scope',
  });

  it('names the referent who acted, and the years of a closure', () => {
    expect(lifeText(line('take-charge'), 'depositor', nameOf)).toContain('name-ana');
    expect(lifeText(line('close'), 'depositor', nameOf)).toContain('6');
    expect(lifeText(line('export'), 'depositor', nameOf)).toContain('scope');
  });

  it('speaks to the depositor as "you" and to a referent about "the person"', () => {
    for (const event of ['withdraw', 'erase-request', 'erase-cancel', 'consent'] as const) {
      expect(lifeText(line(event, null), 'depositor', nameOf)).not.toBe(
        lifeText(line(event, null), 'referent', nameOf)
      );
    }
  });
});

describe('stateText and eraseText', () => {
  it('dates the destruction of a closed dossier from the server week', () => {
    const weeks = { closedWeek: '2026-12-14', destroyWeek: '2031-12-22', eraseDueWeek: null };
    expect(stateText(view({ state: 'closed' }), weeks, nameOf)).toContain(weekLabel('2031-12-22'));
    expect(stateText(view({ state: 'closed' }), null, nameOf)).not.toContain('2031');
  });

  it('says nothing about an erase that nobody asked for', () => {
    expect(eraseText(view(), null)).toBeNull();
    const weeks = { closedWeek: null, destroyWeek: null, eraseDueWeek: '2027-01-04' };
    expect(eraseText(view({ erasePending: true }), weeks)).toContain(weekLabel('2027-01-04'));
  });
});
