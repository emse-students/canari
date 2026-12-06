// @vitest-environment happy-dom
import { readOwedRekeys, recordOwedRekey, settleOwedRekey } from './owedRekeys';

/** The owed re-key record: durable per account, written before the move, dropped when it landed. */
describe('owedRekeys', () => {
  beforeEach(() => localStorage.clear());

  it('records, reads and settles a re-key per account', () => {
    recordOwedRekey('alice', 'g1', 'g2');
    recordOwedRekey('alice', 'g3', 'g4');
    recordOwedRekey('bob', 'g1', 'gX');
    expect(readOwedRekeys('alice')).toEqual({ g1: 'g2', g3: 'g4' });
    expect(readOwedRekeys('bob')).toEqual({ g1: 'gX' });
    settleOwedRekey('alice', 'g1');
    expect(readOwedRekeys('alice')).toEqual({ g3: 'g4' });
    settleOwedRekey('alice', 'g3');
    expect(readOwedRekeys('alice')).toEqual({});
  });

  it('a newer re-key of the same group replaces the older, and a self re-key is not recorded', () => {
    recordOwedRekey('alice', 'g1', 'g2');
    recordOwedRekey('alice', 'g1', 'g5');
    recordOwedRekey('alice', 'g6', 'g6');
    expect(readOwedRekeys('alice')).toEqual({ g1: 'g5' });
  });

  it('an unreadable record reads as none, said at error', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('chat_owed_rekeys:v1:alice', '{not json');
    expect(readOwedRekeys('alice')).toEqual({});
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
