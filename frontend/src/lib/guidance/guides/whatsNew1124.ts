import { CalendarCheck, Repeat, Ticket } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.12.4 (docs/wiki/frontend/guided-help.md#whats-new-in-1124). At most three
 * one-line items, only what a member can SEE or DO that is new (owner, 2026-12-09): no fix, nothing
 * technical. `store/whats-new.txt` may say more. ONE id, one centred step.
 */
export const whatsNew1124: GuideDefinition = {
  id: 'whats-new-1-12-4',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      title: m.guide_news_1124_title,
      items: [
        { icon: CalendarCheck, text: m.guide_news_1124_item_participate },
        { icon: Repeat, text: m.guide_news_1124_item_recurring },
        { icon: Ticket, text: m.guide_news_1124_item_forms },
      ],
    },
  ],
};
