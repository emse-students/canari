import { PhoneIncoming, CheckCheck, ListOrdered } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.11.2 (docs/wiki/frontend/guided-help.md#whats-new-in-1112). At most three
 * one-line items, only what a member can SEE or DO that is new (owner, 2026-12-09): no fix, nothing
 * technical. `store/whats-new.txt` may say more. ONE id, one centred step.
 */
export const whatsNew1112: GuideDefinition = {
  id: 'whats-new-1-11-2',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      title: m.guide_news_1112_title,
      items: [
        { icon: PhoneIncoming, text: m.guide_news_1112_item_join_call },
        { icon: CheckCheck, text: m.guide_news_1112_item_mark_all_read },
        { icon: ListOrdered, text: m.guide_news_1112_item_waiting_list },
      ],
    },
  ],
};
