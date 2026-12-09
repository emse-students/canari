import { Sparkles } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.9.2 (docs/wiki/frontend/guided-help.md#whats-new-in-192). It says what
 * `store/whats-new.txt` says, no more: one centred summary, ONE id (no step waits on a server mode,
 * so the `-mail` twin of 1.9.1 is not needed).
 */
export const whatsNew192: GuideDefinition = {
  id: 'whats-new-1-9-2',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      icon: Sparkles,
      title: m.guide_news_192_title,
      body: m.guide_news_192_body,
    },
  ],
};
