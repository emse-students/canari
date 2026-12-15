import { CalendarClock, SmilePlus } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.11.0 (docs/wiki/frontend/guided-help.md#whats-new-in-1110). At most three
 * one-line items, only what a member can SEE or DO that is new (owner, 2026-12-09): no fix, nothing
 * technical. `store/whats-new.txt` may say more. ONE id, one centred step.
 */
export const whatsNew1110: GuideDefinition = {
  id: 'whats-new-1-11-0',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      title: m.guide_news_1110_title,
      items: [
        { icon: SmilePlus, text: m.guide_news_1110_item_mail_reactions },
        { icon: CalendarClock, text: m.guide_news_1110_item_session },
      ],
    },
  ],
};
