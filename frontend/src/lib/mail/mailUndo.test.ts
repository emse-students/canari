import { describe, expect, it } from 'vitest';
import type { MailFolder } from './mailTypes';
import { undoPlan } from './mailUndo';

function folder(id: string, name: string, role: MailFolder['role'] = null): MailFolder {
  return { id, name, path: `/${name}`, parentId: null, role, total: 0, unread: 0, children: [] };
}
const FOLDERS = [
  folder('2', 'Inbox', 'inbox'),
  folder('3', 'Trash', 'trash'),
  folder('4', 'Junk', 'junk'),
  folder('412', 'Archives'),
  folder('300', 'School'),
];

describe('undoPlan', () => {
  it('goes back from the folder the move chose to the one listed', () => {
    expect(undoPlan('archive', '2', FOLDERS)).toEqual({ fromFolderId: '412', toFolderId: '2' });
    expect(undoPlan('trash', '2', FOLDERS)).toEqual({ fromFolderId: '3', toFolderId: '2' });
    expect(undoPlan('spam', '2', FOLDERS)).toEqual({ fromFolderId: '4', toFolderId: '2' });
    expect(undoPlan('not_spam', '4', FOLDERS)).toEqual({ fromFolderId: '2', toFolderId: '4' });
    expect(undoPlan('move', '2', FOLDERS, '300')).toEqual({ fromFolderId: '300', toFolderId: '2' });
  });

  it('offers none for a permanent delete, or a move onto itself', () => {
    expect(undoPlan('delete', '3', FOLDERS)).toBeNull();
    expect(undoPlan('move', '300', FOLDERS, '300')).toBeNull();
    expect(undoPlan('read', '2', FOLDERS)).toBeNull();
  });

  it('offers one in the Suivis view: each message returns to its own folder', () => {
    expect(undoPlan('trash', null, FOLDERS)).toEqual({ fromFolderId: '3', toFolderId: null });
  });

  it('offers none when the destination is not in the tree', () => {
    expect(
      undoPlan(
        'archive',
        '2',
        FOLDERS.filter((f) => f.id !== '412')
      )
    ).toBeNull();
    expect(undoPlan('move', '2', FOLDERS)).toBeNull();
  });
});
