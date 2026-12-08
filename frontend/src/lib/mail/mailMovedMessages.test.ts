import { describe, expect, it } from 'vitest';
import { movedMessageIds } from './mailMovedMessages';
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

describe('movedMessageIds', () => {
  it('leaves the messages of Trash, Junk, Sent and Drafts out, as the action itself does', () => {
    const all = [msg('a', '2'), msg('b', '3'), msg('c', '4'), msg('d', '5'), msg('e', '300')];
    expect(movedMessageIds(all, FOLDERS, 'inbox')).toEqual(['a', 'e']);
  });

  it('takes the messages of the folder listed along, whatever its role', () => {
    const all = [msg('a', '2'), msg('b', '3'), msg('d', '5')];
    expect(movedMessageIds(all, FOLDERS, 'trash')).toEqual(['a', 'b']);
  });

  it('an earlier trashed message of the same conversation is not among them', () => {
    expect(movedMessageIds([msg('old', '3'), msg('new', '2')], FOLDERS, 'inbox')).toEqual(['new']);
  });
});
