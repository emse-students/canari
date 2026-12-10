import { describe, expect, it } from 'vitest';
import { mailRowMenuKeys } from './mailRowMenu';

describe('mailRowMenuKeys', () => {
  it('offers the opposite of the row state, in the documented order', () => {
    expect(mailRowMenuKeys({ unread: true, flagged: false, canArchive: true })).toEqual([
      'open',
      'read',
      'flag',
      'archive',
      'move',
      'trash',
    ]);
    expect(mailRowMenuKeys({ unread: false, flagged: true, canArchive: true })).toEqual([
      'open',
      'unread',
      'unflag',
      'archive',
      'move',
      'trash',
    ]);
  });

  it('has no archive entry in the archive folder, but the way back to the inbox', () => {
    const keys = mailRowMenuKeys({ unread: false, flagged: false, canArchive: false });
    expect(keys).not.toContain('archive');
    expect(keys).toContain('unarchive');
    expect(keys).toContain('move');
  });
});
