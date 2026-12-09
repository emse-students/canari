import { Sparkles } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.10.0 (docs/wiki/frontend/guided-help.md#whats-new-in-1100). It says what
 * `store/whats-new.txt` says, no more: one centred summary, ONE id (no step waits on a server mode,
 * so the `-mail` twin of 1.9.1 is not needed).
 */
export const whatsNew1100: GuideDefinition = {
  id: 'whats-new-1-10-0',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      icon: Sparkles,
      title: m.guide_news_1100_title,
      body: m.guide_news_1100_body,
    },
  ],
};
