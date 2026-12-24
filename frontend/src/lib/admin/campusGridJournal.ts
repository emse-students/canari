import { m } from '$lib/paraglide/messages';

/** The sentence for a journal action; an action this client does not know is shown as it was written. */
export function journalActionLabel(action: string): string {
  switch (action) {
    case 'campus_created':
      return m.admin_grid_journal_campus_created();
    case 'campus_renamed':
      return m.admin_grid_journal_campus_renamed();
    case 'campus_deleted':
      return m.admin_grid_journal_campus_deleted();
    case 'formation_created':
      return m.admin_grid_journal_formation_created();
    case 'formation_renamed':
      return m.admin_grid_journal_formation_renamed();
    case 'formation_deleted':
      return m.admin_grid_journal_formation_deleted();
    case 'couple_attached':
      return m.admin_grid_journal_couple_attached();
    case 'couple_detached':
      return m.admin_grid_journal_couple_detached();
    case 'rule_deleted':
      return m.admin_grid_journal_rule_deleted();
    case 'grant_revoked':
      return m.admin_grid_journal_grant_revoked();
    case 'governor_cleared':
      return m.admin_grid_journal_governor_cleared();
    default:
      return action;
  }
}
