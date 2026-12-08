import { describe, expect, it } from 'vitest';
import { folderEmptyRequest } from './zimbraRequests';
import { emptyConfirmText } from './mailEmpty';
import { subfolderCount } from './mailStore.svelte';
import type { MailFolder } from './mailTypes';

function folder(role: MailFolder['role'], children: MailFolder[] = []): MailFolder {
  return { id: '3', name: 'x', path: '/x', parentId: null, role, total: 0, unread: 0, children };
}
const leaf = (): MailFolder => folder(null);

describe('the empty confirmation and the request scope agree', () => {
  it('counts every subfolder, nested ones too', () => {
    expect(subfolderCount(folder('trash'))).toBe(0);
    expect(subfolderCount(folder('trash', [leaf(), folder(null, [leaf()])]))).toBe(3);
  });

  it('a folder with subfolders names how many, because the request is recursive', () => {
    const tree = folder('trash', [leaf(), folder(null, [leaf()])]);
    expect(JSON.stringify(folderEmptyRequest('3'))).toContain('"recursive":true');
    expect(emptyConfirmText(tree)).toContain('3');
    expect(emptyConfirmText(tree)).not.toBe(emptyConfirmText(folder('trash')));
    // One subfolder reads as a singular sentence (no digit), still different from the plain text.
    expect(emptyConfirmText(folder('junk', [leaf()]))).toContain('sous-dossier');
    expect(emptyConfirmText(folder('junk', [leaf()]))).not.toBe(emptyConfirmText(folder('junk')));
  });

  it('a folder without subfolders keeps the plain text', () => {
    expect(emptyConfirmText(folder('trash'))).not.toMatch(/\d/);
    expect(emptyConfirmText(folder('junk'))).not.toMatch(/\d/);
  });
});
