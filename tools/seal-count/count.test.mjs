import { describe, expect, test } from 'bun:test';
import { Readable } from 'node:stream';
import { causeOf, countSeals, countStream, formatReport, parseSeal } from './count.mjs';

const DROPPED =
  '[HISTORY_WITHHELD] 1a2b3c4d... sealed - device events were dropped; no history is answered there to anyone';
const UNDECIDED =
  '[HISTORY_WITHHELD] 5e6f7a8b... sealed - a device event could not be decided; no history is answered there to anyone';
const TOO_MANY =
  '[HISTORY_WITHHELD] more than 32 devices withheld in 9c0d1e2f... - the conversation is sealed, no history is answered there to anyone';
const TOO_MANY_DEPARTED =
  '[HISTORY_WITHHELD] more than 32 withheld devices left 9c0d1e2f... - the conversation is sealed, no history is answered there to anyone';

describe('parseSeal', () => {
  test('names the conversation and the cause of each seal wording', () => {
    expect(parseSeal(DROPPED)).toEqual({ conversation: '1a2b3c4d', cause: 'device-events-dropped' });
    expect(parseSeal(UNDECIDED)).toEqual({ conversation: '5e6f7a8b', cause: 'device-event-undecided' });
    expect(parseSeal(TOO_MANY)).toEqual({ conversation: '9c0d1e2f', cause: 'too-many-withheld' });
    expect(parseSeal(TOO_MANY_DEPARTED)).toEqual({
      conversation: '9c0d1e2f',
      cause: 'too-many-departed',
    });
  });

  test('a line that is not a seal is not one', () => {
    expect(parseSeal('[HISTORY_WITHHELD] 1a2b3c4d... answered again: vouched')).toBeNull();
    expect(parseSeal('[HISTORY_WITHHELD] 3 seal(s) written elsewhere adopted')).toBeNull();
    expect(parseSeal('something else sealed')).toBeNull();
  });

  test('a wording this list does not know is counted as other, never dropped', () => {
    expect(
      parseSeal('[HISTORY_WITHHELD] abcd1234... sealed - a new reason; no history is answered there to anyone')
    ).toEqual({ conversation: 'abcd1234', cause: 'other' });
    expect(causeOf('anything')).toBe('other');
  });
});

describe('countSeals', () => {
  test('counts lines and distinct conversations per cause', () => {
    const log = [DROPPED, DROPPED, UNDECIDED, 'noise', TOO_MANY, TOO_MANY_DEPARTED].join('\n');
    const { total, byCause } = countSeals(log);
    expect(total).toBe(5);
    expect(byCause.get('device-events-dropped')).toEqual({
      count: 2,
      conversations: new Set(['1a2b3c4d']),
    });
    expect(byCause.get('too-many-withheld')?.count).toBe(1);
  });

  test('an empty log reports zero, in so many words', () => {
    expect(formatReport(countSeals(''))).toBe('seal-count: total 0 seal line(s)');
  });

  test('the report is sorted by count and ends with the total', () => {
    const out = formatReport(countSeals([UNDECIDED, DROPPED, DROPPED].join('\r\n')));
    expect(out.split('\n')).toEqual([
      'seal-count: device-events-dropped - 2 line(s), 1 conversation(s)',
      'seal-count: device-event-undecided - 1 line(s), 1 conversation(s)',
      'seal-count: total 3 seal line(s)',
    ]);
  });
});

describe('countStream', () => {
  test('counts a stream in chunks that split lines, without holding it whole', async () => {
    const lines = [DROPPED, 'noise', UNDECIDED, DROPPED].join('\n');
    // Cut in the middle of a line: the reader must rejoin it.
    const cut = DROPPED.length + 5;
    const tally = await countStream(Readable.from([lines.slice(0, cut), lines.slice(cut)]));
    expect(tally.total).toBe(3);
    expect(tally.byCause.get('device-events-dropped').count).toBe(2);
    expect(formatReport(tally)).toBe(formatReport(countSeals(lines)));
  });
});
