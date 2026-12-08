import { describe, expect, it } from 'vitest';
import { groupByOrigin, movedMessages } from './mailMovedMessages';
import type { MailFolder } from './mailTypes';

const folder = (id: string, role: string | null, children: MailFolder[] = []): MailFolder =>
  ({ id, name: id, role, unread: 0, total: 0, children }) as unknown as MailFolder;

const FOLDERS = [
  folder('2', 'inbox'),
  folder('3', 'trash'),
  folder('4', 'junk'),
  folder('5', 'sent'),
  folder('300', null),
];

const msg = (id: string, folderId: string) => ({ id, folderId });

describe('movedMessages', () => {
  it('leaves the messages of Trash, Junk, Sent and Drafts out, as the action itself does', () => {
    const all = [msg('a', '2'), msg('b', '3'), msg('c', '4'), msg('d', '5'), msg('e', '300')];
    expect(movedMessages(all, FOLDERS, 'inbox')).toEqual([
      { id: 'a', folderId: '2' },
      { id: 'e', folderId: '300' },
    ]);
  });

  it('takes the messages of the folder listed along, whatever its role', () => {
    const all = [msg('a', '2'), msg('b', '3'), msg('d', '5')];
    expect(movedMessages(all, FOLDERS, 'trash')).toEqual([
      { id: 'a', folderId: '2' },
      { id: 'b', folderId: '3' },
    ]);
  });

  it('an earlier trashed message of the same conversation is not among them', () => {
    expect(movedMessages([msg('old', '3'), msg('new', '2')], FOLDERS, 'inbox')).toEqual([
      { id: 'new', folderId: '2' },
    ]);
  });

  it('a message already in the destination is left out', () => {
    expect(movedMessages([msg('old', '300'), msg('new', '2')], FOLDERS, 'inbox', '300')).toEqual([
      { id: 'new', folderId: '2' },
    ]);
  });

  it('a message in a SUBFOLDER of the Trash or Junk is left out too', () => {
    const tree = [
      folder('2', 'inbox'),
      folder('3', 'trash', [folder('31', null, [folder('311', null)])]),
    ];
    expect(movedMessages([msg('a', '31'), msg('b', '311'), msg('c', '2')], tree, 'inbox')).toEqual([
      { id: 'c', folderId: '2' },
    ]);
  });

  it('the Trash listed takes its own subfolders along', () => {
    const tree = [folder('3', 'trash', [folder('31', null)])];
    expect(movedMessages([msg('a', '31')], tree, 'trash')).toEqual([{ id: 'a', folderId: '31' }]);
  });
});

describe('groupByOrigin', () => {
  it('one group per origin folder, in order', () => {
    const groups = groupByOrigin([msg('a', '2'), msg('b', '300'), msg('c', '2')]);
    expect([...groups]).toEqual([
      ['2', ['a', 'c']],
      ['300', ['b']],
    ]);
  });
});
