import { CalendarDays, Palette, UserRound } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.12.0 (docs/wiki/frontend/guided-help.md#whats-new-in-1120). At most three
 * one-line items, only what a member can SEE or DO that is new (owner, 2026-12-09): no fix, nothing
 * technical. `store/whats-new.txt` may say more. ONE id, one centred step.
 */
export const whatsNew1120: GuideDefinition = {
  id: 'whats-new-1-12-0',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      title: m.guide_news_1120_title,
      items: [
        { icon: CalendarDays, text: m.guide_news_1120_item_calendar },
        { icon: Palette, text: m.guide_news_1120_item_backdrops },
        { icon: UserRound, text: m.guide_news_1120_item_player_page },
      ],
    },
  ],
};
