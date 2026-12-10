/** What a row menu entry asks: `open`, or a `MailUiAction` run by the screen's own handler. */
export type MailRowMenuKey =
  | 'open'
  | 'read'
  | 'unread'
  | 'flag'
  | 'unflag'
  | 'archive'
  | 'unarchive'
  | 'move'
  | 'trash';

/**
 * The entries of a row's menu, in order: Ouvrir, lu / non lu, suivre / ne plus suivre, Archiver
 * (in the archive: Remettre dans la boite de reception), Deplacer vers, Supprimer. Each entry is the opposite of the row's state
 * where it toggles, exactly as the action bar and the reader's star offer it.
 */
export function mailRowMenuKeys(row: {
  unread: boolean;
  flagged: boolean;
  canArchive: boolean;
}): MailRowMenuKey[] {
  return [
    'open',
    row.unread ? 'read' : 'unread',
    row.flagged ? 'unflag' : 'flag',
    row.canArchive ? 'archive' : 'unarchive',
    'move',
    'trash',
  ];
}
