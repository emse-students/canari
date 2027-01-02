import { resolve } from '$app/paths';
import { isHttpsSignInCallback, OIDC_SIGNED_OUT_HOST } from '$lib/mobile/appSiteAssociation';
import { chatTargetOfLink } from '$lib/mobile/chatLinkTarget';
import { appRouteForDeepLink, proposalQueueAssociationId } from '$lib/mobile/deepLinkRoutes';
import { parseOwnLink } from '$lib/mobile/ownSchemeLink';
import { shopReturnPath } from '$lib/shop/checkoutReturn';
import { openClaimedAppLink } from '$lib/utils/appLinkNavigation';
import { noteOpenRoutedNowhere } from '$lib/utils/chat/resumeOpening.svelte';
import { closePayerPage } from '$lib/utils/paymentPage';
import { CHECKOUT_RETURN_HOST } from '$lib/utils/checkoutCallbacks';
import type { AppPath } from '$lib/utils/internalPath';
import { describeDeepLink } from '$lib/utils/logSanitize';
import { routerReady } from '$lib/navigation/routerReady';

/**
 * ROUTES APP LINKS, from whichever source delivered them: the deep-link plugin (`onOpenUrl`, the
 * launch URL) or the iOS notification tap (`notificationTapDrain.ts`). Out of `hooks.client.ts` so
 * its outcomes are driven by a test: every branch starts a landing or a navigation, or says the open
 * routes NOWHERE (`noteOpenRoutedNowhere`) - a resume that opened the link holds the conversation
 * it found on screen until one of the three is known (`resumeOpening.svelte.ts`).
 */
export function processAppLinks(urls: string[], ready: Promise<void> = routerReady): void {
  console.log('[hooks] onOpenUrl called with', urls.length, 'URL(s)');
  // NOTHING IS ROUTED BEFORE THE ROUTER'S FIRST NAVIGATION HAS SETTLED ({@link routerReady}). A
  // cold-start tap delivers its link before SvelteKit has a current page, and a `goto` then throws
  // (`Cannot read properties of null (reading 'pathname')`) or aborts the first navigation: a tap on
  // the agenda or the moderation queue landed nowhere (owner's Android log, 2026-11-25). Waiting here,
  // once, for every branch - chat, page, checkout, sign-in - is the same wait the iOS tap drain
  // makes, so there is one implementation of "the router can take a navigation now".
  void ready.then(() => routeAppLinks(urls));
}

/** Routes each link once the router is ready; see {@link processAppLinks}. */
function routeAppLinks(urls: string[]): void {
  for (const url of urls) {
    console.log('[hooks] Processing URL:', describeDeepLink(url));

    try {
      // OUR scheme is parsed from the string, once ({@link parseOwnLink}); only web links go
      // through the engine's URL parser, whose non-special-scheme host handling varies by WebView.
      const own = parseOwnLink(url);
      const web = own ? null : new URL(url);
      console.log('[hooks] Parsed link:', own ? 'own scheme' : `protocol: ${web?.protocol}`);

      // A sign-in returning on a claimed host is a callback, not a page to open.
      const httpsCallback = web !== null && isHttpsSignInCallback(web);

      // Public web link (App Link / universal link): https://canari.emse.fr/posts/…
      if (web && !httpsCallback && (web.protocol === 'https:' || web.protocol === 'http:')) {
        if (openClaimedAppLink(web.href)) continue;
      }

      // A page leaving an in-app browser (Messenger, Instagram) on iOS:
      // fr.emse.canari://open?url=<public Canari URL> (`$lib/mobile/openInApp`). Opened only
      // if it is a CLAIMED Canari page, exactly as the Universal Link would have been - anyone
      // can write this URL, so it must not reach anything a Universal Link cannot.
      if (own && own.name === 'open') {
        const target = own.searchParams.get('url') ?? '';
        if (!openClaimedAppLink(target)) {
          console.warn(
            '[hooks] open link names no claimed Canari page, ignoring:',
            describeDeepLink(target)
          );
          noteOpenRoutedNowhere('an open link to no claimed page');
        }
        continue;
      }

      // Chat conversation deep link: fr.emse.canari://chat/{groupId}
      // A community channel target (`channel_<uuid>`) opens under /communities, not /chat.
      if (own && own.name === 'chat') {
        const groupId = chatTargetOfLink(url);
        if (!groupId) noteOpenRoutedNowhere('a chat link naming no conversation');
        // A LINK NAVIGATES, IT NEVER ANSWERS A CALL. The native answer is carried by a
        // private intent (`pending_call_accept.json`, `$lib/stores/pendingCallAccept`); a
        // parameter of this URL is never read as one, whoever opened it.
        if (own.searchParams.has('acceptCall')) {
          console.warn('[hooks] a chat link carried acceptCall - ignored, links never answer');
        }
        if (groupId) {
          Promise.all([
            import('$lib/stores/notifNav.svelte'),
            import('$lib/stores/globalChatSingleton.svelte'),
          ])
            .then(([{ notifNav }, { appendLog }]) => {
              // The one line that says the native half of a notification tap worked. Without
              // it the chain - PendingIntent, onNewIntent, the deep-link plugin, this handler -
              // fails silently and indistinguishably at four different hops.
              appendLog(`[notifNav] deep link received: ${describeDeepLink(url)} -> chat target`);
              // PUBLISHING THE TARGET IS ALL THIS DOES, AND ROUTING IS SOMEBODY ELSE'S JOB.
              // It used to route here as well, so one landing drove TWO navigations to the
              // same route: this one, and the landing effect in `ChatBackgroundService`,
              // which is the one that can also SELECT the conversation once it arrives. Two
              // pushes of `/chat` is one extra Back press for the reader, and the `catch` here
              // assigned `window.location.href` - a full document load that discards the back
              // stack entirely, on a path whose whole purpose is to leave one behind.
              //
              // The effect is the survivor because it is the one that works on a COLD start:
              // a `goto` from here can fire before the SvelteKit router exists and no-op in
              // silence, which is what the effect's own comment has said all along.
              notifNav.navigate(groupId, 'deep-link');
            })
            .catch((err) => {
              // The target never reached the landing: nothing will open. Said - to the log, and
              // to a resume holding the conversation it found on screen.
              console.error('[hooks] chat link could not be published:', err);
              noteOpenRoutedNowhere('a chat link whose landing could not be published');
            });
        }
        continue;
      }

      // Page deep links a notification tap lands on: post/{id}, form/{id}, posts, calendar,
      // admin-agenda. The table is `appRouteForDeepLink`; a host it does not own falls through
      // to the handlers below.
      // A proposal push (repost, co-organisation): its page is reached by SLUG, so the
      // association is looked up first - the path the notifications page takes for the same
      // row. A lookup that fails is logged, never replaced by another destination.
      const queueAssociationId = own ? proposalQueueAssociationId(own) : null;
      if (queueAssociationId) {
        Promise.all([
          import('$app/navigation'),
          import('$lib/stores/globalChatSingleton.svelte'),
          import('$lib/posts/notificationTarget'),
          import('$lib/associations/api'),
        ])
          .then(async ([{ goto }, { appendLog }, { resolveNotificationHref }, assos]) => {
            appendLog(`[notifNav] deep link received: ${describeDeepLink(url)} -> proposals queue`);
            const route = await resolveNotificationHref(
              { type: 'repost_proposed', postId: queueAssociationId },
              async (id) => (await assos.getAssociation(id)).slug
            );
            // Unreachable for `repost_proposed` (it always has a slug route); kept because the
            // signature is `string | null` and a null must never reach `goto`.
            if (!route) {
              noteOpenRoutedNowhere('a proposals link with no destination');
              console.warn('[hooks] proposals queue has no destination');
              return;
            }
            return goto(route);
          })
          .catch((err) => {
            console.error('[hooks] Proposal queue navigation failed', err);
            noteOpenRoutedNowhere('a proposals link whose navigation failed');
          });
        continue;
      }

      const pageRoute = own ? appRouteForDeepLink(own) : null;
      if (pageRoute) {
        Promise.all([import('$app/navigation'), import('$lib/stores/globalChatSingleton.svelte')])
          .then(([{ goto }, { appendLog }]) => {
            // The same line the chat branch prints: the first absent one names the broken hop.
            appendLog(
              `[notifNav] deep link received: ${describeDeepLink(url)} -> ${`/${pageRoute.split('/')[1] ?? ''}`}`
            );
            return goto(pageRoute);
          })
          .catch((err) => {
            console.error(
              '[hooks] Navigation to',
              `/${pageRoute.split('/')[1] ?? ''}`,
              'failed',
              err
            );
            noteOpenRoutedNowhere('a page link whose navigation failed');
          });
        continue;
      }

      // Checkout return: fr.emse.canari://payment/success|cancel?…
      if (own && own.name === CHECKOUT_RETURN_HOST) {
        // The payer's page (iOS sheet) may still be over the app: close it, the return is here.
        void closePayerPage();
        const path = own.pathname.replace(/\/$/, '') || '/';
        // A form return names its submission: the server puts `submission_id` in place of
        // the `session_id` placeholder, which Lydia never fills (return-url-key.ts).
        const submissionId = own.searchParams.get('submission_id');
        const registered = own.searchParams.get('registered');
        const postId = own.searchParams.get('post_id');

        const navigate = (target: AppPath) => {
          import('$app/navigation')
            .then(({ goto }) => goto(target))
            .catch(() => {
              window.location.href = target;
            });
        };

        if (path === '/success') {
          const purchaseSuccess = own.searchParams.get('purchase_success');
          const productId = own.searchParams.get('product_id') ?? own.searchParams.get('productId');
          if (purchaseSuccess && productId) {
            // The attempt the server named (`checkout_id`) is carried, so the shop asks
            // about THAT one.
            navigate(shopReturnPath('purchase_success', own.searchParams));
          } else if (submissionId) {
            navigate(`/forms/success?submission_id=${encodeURIComponent(submissionId)}`);
          } else if (registered) {
            const q = new URLSearchParams({ registered });
            if (postId) q.set('post_id', postId);
            navigate(`/posts?${q}`);
          } else {
            navigate('/posts');
          }
        } else if (path === '/cancel') {
          if (own.searchParams.get('purchase_cancel')) {
            navigate(shopReturnPath('purchase_cancel', own.searchParams));
          } else if (submissionId) {
            navigate(`/forms/cancel?submission_id=${encodeURIComponent(submissionId)}`);
          } else {
            navigate('/forms');
          }
        } else {
          console.warn(
            `[hooks] checkout return to no known page, ignoring: ${describeDeepLink(url)}`
          );
          noteOpenRoutedNowhere('a checkout return to no known page');
        }
        continue;
      }

      // MiConnect's answer to a sign-out (`leaveSignedOut`): its session is ended, and arriving
      // here is what closed the in-app browser. The app went to `/login` when it opened that
      // browser, so there is nothing to route - only the proof to record, since nothing else
      // tells a sign-out that reached MiConnect from one whose browser was closed by hand.
      if (own && own.name === OIDC_SIGNED_OUT_HOST) {
        // Nothing to route: the app already stands on `/login`.
        noteOpenRoutedNowhere('the sign-out browser coming back');
        import('$lib/stores/globalChatSingleton.svelte')
          .then(({ appendLog }) =>
            appendLog('[AUTH] MiConnect session ended - the sign-out browser came back')
          )
          .catch((err) => console.error('[hooks] Could not log the MiConnect sign-out', err));
        continue;
      }

      // A host of our own scheme that no table above owns: a push from a newer server. The
      // tap must land somewhere a reader can see the notification, never nowhere.
      if (own && own.name !== 'callback') {
        console.warn(
          `[hooks] unknown deep-link host, opening notifications: ${describeDeepLink(url)}`
        );
        import('$app/navigation')
          .then(({ goto }) => goto(resolve('/notifications')))
          .catch((err) => {
            console.error('[hooks] Notifications navigation failed', err);
            noteOpenRoutedNowhere('an unknown-host link whose navigation failed');
          });
        continue;
      }

      // Only handle the OIDC callback: our scheme's, or the claimed `https` return
      const callback = httpsCallback ? web : own?.name === 'callback' ? own : null;
      if (!callback) {
        console.log('[hooks] URL is not our deep link, ignoring');
        noteOpenRoutedNowhere('a link that is not ours');
        continue;
      }

      // Extract OIDC parameters
      const code = callback.searchParams.get('code');
      const state = callback.searchParams.get('state');
      const error = callback.searchParams.get('error');
      const error_description = callback.searchParams.get('error_description');

      console.log('[hooks] Deep-link parameters:', {
        has_code: !!code,
        has_state: !!state,
        has_error: !!error,
      });

      // Handle error response from Authentik
      if (error) {
        const msg = error_description || error;
        console.log('[hooks] Auth error on the OIDC callback, code:', error);
        import('$app/navigation')
          .then(({ goto }) => goto(`/auth/callback?error=${encodeURIComponent(msg)}`))
          .catch(() => {
            window.location.href = `/auth/callback?error=${encodeURIComponent(msg)}`;
          });
        return;
      }

      // Handle successful OIDC response
      if (code && state) {
        console.log('[hooks] Valid OIDC response, redirecting to /auth/callback');
        import('$app/navigation')
          .then(({ goto }) =>
            goto(
              `/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
            )
          )
          .catch(() => {
            window.location.href = `/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
          });
        return;
      }

      console.warn('[hooks] Missing code or state in callback URL');
      noteOpenRoutedNowhere('a callback with no code or state');
    } catch (err) {
      console.error('[hooks] Error processing deep link URL:', describeDeepLink(url), err);
      noteOpenRoutedNowhere('a link that could not be processed');
    }
  }
}
