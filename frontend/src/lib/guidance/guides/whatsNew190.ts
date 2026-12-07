import { Clapperboard, Mail, Sparkles } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import { mailTabMode } from '$lib/stores/appVersionCheck.svelte';
import type { GuideDefinition } from '../guideTypes';

/** The mail tab is switched on by the server: the ONE predicate the news and the tour both read. */
export const mailTabIsOn = (): boolean => mailTabMode() === 'on';

/**
 * WHAT'S NEW IN 1.9.0 (docs/wiki/frontend/guided-help.md#whats-new-in-190). It says what
 * `store/whats-new.txt` says, no more.
 *
 * TWO news ids, because the school-mail tab is switched on by a SERVER mode (`mail.mode`) AFTER the
 * stable ships: one declaration would either wait for the mode (holding back the rest) or be seen
 * while the tab is hidden (burning the mail step for good). So the mail step is its own help, listed
 * FIRST (the one-help-per-visit cap then shows it before the general one), `eligible` only while the
 * mode reads `on`, and anchored on `nav.mail` - which the interface marks only for an account whose
 * tab is drawn, so an ineligible address leaves it out (not-rendered, put back, never recorded).
 * Until both hold it is never offered, hence never recorded.
 */
export const whatsNew190Mail: GuideDefinition = {
  id: 'whats-new-1-9-0-mail',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  // The same accessor the tab itself draws by (live answer, else the device's last heard value).
  eligible: mailTabIsOn,
  steps: [
    {
      id: 'mail',
      anchor: 'nav.mail',
      icon: Mail,
      title: m.guide_news_190_mail_title,
      body: m.guide_news_190_mail_body,
    },
  ],
};

/** The rest of the 1.9.0 notes: the viewer opened by a publication, then a centred summary. */
export const whatsNew190: GuideDefinition = {
  id: 'whats-new-1-9-0',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'reels',
      anchor: 'posts.reels',
      icon: Clapperboard,
      title: m.guide_news_190_reels_title,
      body: m.guide_news_190_reels_body,
    },
    {
      id: 'more',
      anchor: null,
      icon: Sparkles,
      title: m.guide_news_190_more_title,
      body: m.guide_news_190_more_body,
    },
  ],
};
