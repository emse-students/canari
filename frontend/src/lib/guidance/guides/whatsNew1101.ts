import { Images, BookUser, LifeBuoy } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.10.1 (docs/wiki/frontend/guided-help.md#whats-new-in-1101). At most three
 * one-line items, only what a member can SEE or DO that is new (owner, 2026-12-09): no fix, nothing
 * technical. `store/whats-new.txt` may say more. ONE id, one centred step.
 */
export const whatsNew1101: GuideDefinition = {
  id: 'whats-new-1-10-1',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      title: m.guide_news_1101_title,
      items: [
        { icon: Images, text: m.guide_news_1101_item_photos },
        { icon: BookUser, text: m.guide_news_1101_item_directory },
        { icon: LifeBuoy, text: m.guide_news_1101_item_log },
      ],
    },
  ],
};
