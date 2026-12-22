import { CalendarClock, PartyPopper } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.12.2 (docs/wiki/frontend/guided-help.md#whats-new-in-1122). At most three
 * one-line items, only what a member can SEE or DO that is new (owner, 2026-12-09): no fix, nothing
 * technical. `store/whats-new.txt` may say more. ONE id, one centred step.
 */
export const whatsNew1122: GuideDefinition = {
  id: 'whats-new-1-12-2',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      title: m.guide_news_1122_title,
      items: [
        { icon: CalendarClock, text: m.guide_news_1122_item_agenda_list },
        { icon: PartyPopper, text: m.guide_news_1122_item_two_calendars },
      ],
    },
  ],
};
