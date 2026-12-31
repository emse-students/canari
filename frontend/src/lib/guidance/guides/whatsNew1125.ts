import { MessageCircleQuestion, BellRing, Images } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.12.5 (docs/wiki/frontend/guided-help.md#whats-new-in-1125). At most three
 * one-line items, only what a member can SEE or DO that is new (owner, 2026-12-09): no fix, nothing
 * technical. `store/whats-new.txt` may say more. ONE id, one centred step.
 */
export const whatsNew1125: GuideDefinition = {
  id: 'whats-new-1-12-5',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      title: m.guide_news_1125_title,
      items: [
        { icon: MessageCircleQuestion, text: m.guide_news_1125_item_quiz },
        { icon: BellRing, text: m.guide_news_1125_item_reactions },
        { icon: Images, text: m.guide_news_1125_item_photos },
      ],
    },
  ],
};
