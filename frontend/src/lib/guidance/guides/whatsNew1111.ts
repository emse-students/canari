import { FolderDown, NotebookPen, Trophy } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.11.1 (docs/wiki/frontend/guided-help.md#whats-new-in-1111). At most three
 * one-line items, only what a member can SEE or DO that is new (owner, 2026-12-09): no fix, nothing
 * technical. `store/whats-new.txt` may say more. ONE id, one centred step.
 */
export const whatsNew1111: GuideDefinition = {
  id: 'whats-new-1-11-1',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      title: m.guide_news_1111_title,
      items: [
        { icon: Trophy, text: m.guide_news_1111_item_minesweeper_achievements },
        { icon: NotebookPen, text: m.guide_news_1111_item_mail_drafts },
        { icon: FolderDown, text: m.guide_news_1111_item_save_where },
      ],
    },
  ],
};
