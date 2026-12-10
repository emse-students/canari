<script lang="ts" module>
  // The state lives in its own module so a reader of the fact never imports this component's graph.
  import { nativeTabBar } from '$lib/navigation/nativeTabBarState.svelte';
  export { nativeTabBar };
</script>

<script lang="ts">
  import { internalPath } from '$lib/utils/internalPath';
  import { resolve } from '$app/paths';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    configureTabBar,
    getTabBarInsets,
    onTabSelected,
    removeTabBar,
    selectTab,
    setBadge,
    type TabSelectedListener,
  } from '@sosweetham/tauri-plugin-system-components-api';
  import { mobileNavPlaces, resolveActivePlaceId, type AppPlace } from '$lib/navigation/places';
  import { mailTabVisible, watchMailTab } from '$lib/mail/mailClient.svelte';
  import { placeBadge } from '$lib/navigation/placeBadge.svelte';
  import { PLACE_ICONS } from '$lib/navigation/placeIcons';
  import { classColorHex, lucideIconPng, TAB_ICON_CLASSES } from '$lib/mobile/nativeTabIcons';
  import { themeStore } from '$lib/stores/themeStore.svelte';
  import { Log } from '$lib/utils/Log';
  import { registerGuideRegion } from '$lib/guidance/guideAnchors.svelte';
  import { modalWebLayer } from '$lib/navigation/nativeTabBarState.svelte';
  import { invokeSequenced } from '$lib/services/systemComponentsCommands';
  import { handlePlaceTap, scrollPageToTop } from '$lib/navigation/scrollToTop';
  import { onStatusBarTap } from '$lib/mobile/nativeStatusBarTap';

  /**
   * THE BOTTOM BAR AS A NATIVE UITabBar, ON iOS ONLY - Liquid Glass on iOS 26 (user, 2026-09-29).
   *
   * It replaces `BottomNav` in the iOS app and offers the same places (`mobileNavPlaces`: the four, and Mail while its gate is open),
   * the same GLYPHS (`PLACE_ICONS`, rasterised - user, 2026-09-30) in the text colour, the selected
   * one in the web bar's yellow, and NO tint on the bar itself (both states are drawn coloured). It
   * carries the same unread dot (`placeBadge`), and appears under the same conditions the layout
   * already applies to the web bar, which it receives as `visible`. The web bar is `md:hidden`, so
   * this one hides at the same width.
   *
   * ICONS ONLY, AND VOICEOVER NAMES NOTHING - A DECISION, NOT AN OVERSIGHT. The plugin's item title is
   * at once the visible label and the accessible one, and the web bar draws no text; the user chose
   * the icons knowing the tabs are announced without names (2026-09-29). Giving them names back
   * means a title here, or a patched plugin.
   *
   * The space the bar covers is the PLUGIN's answer (`getTabBarInsets`), written to
   * `--bottom-nav-reserve`, which is what `.page-scroll-wrap` and `.mobile-nav-inset` reserve: the
   * floating iOS 26 pill and the classic bar are not the web bar's `--bottom-nav-height`.
   */
  interface Props {
    /**
     * The layout's own rule for the bottom bar: not with the keyboard up, not in an open
     * conversation. The login page does not mount this at all.
     */
    visible: boolean;
  }

  let { visible }: Props = $props();

  // The places follow the Mail tab's gate (D10, D12): a reconfiguration when it opens or shuts.
  watchMailTab();
  const places = $derived(mobileNavPlaces({ mail: mailTabVisible() }));

  const WIDE_QUERY = '(min-width: 48rem)';
  let wide = $state(false);
  let listener: TabSelectedListener | null = null;
  let statusBarListener: { unregister: () => Promise<void> } | null = null;
  let destroyed = false;
  /** The last badge value sent per place, so a re-render that changes nothing sends nothing. */
  let sentBadges: Record<string, string | undefined> = {};
  /** The rasterised glyphs per place, both states, and the two colours they were drawn in. */
  let icons: Record<string, { normal: string; selected: string }> = {};
  let iconsDrawnIn: string | null = null;
  /** The two colours of the glyphs the bar HOLDS (set once the plugin answered) - a theme change's reference. */
  let coloursDrawn: string | null = null;

  /** The resting and selected colours of the CURRENT theme, read off the DOM. */
  function currentColours(): string {
    return `${classColorHex(TAB_ICON_CLASSES.normal)}/${classColorHex(TAB_ICON_CLASSES.selected)}`;
  }

  /**
   * Draws both states of every glyph in the current theme's colours - once per pair of colours.
   *
   * KEYED ON THE COLOURS, NOT ON `themeStore.isDark`: the colours are read off the DOM
   * (`data-theme`, which `app.html` sets before first paint), and this component's `onMount` runs
   * BEFORE the root layout's, so before `themeStore.init()`. On a phone in dark mode the store still
   * said light while the DOM said dark, the dark glyphs were filed as light, and switching to light
   * found "light" already drawn and redrew nothing - the resting glyphs stayed `#e4e6eb` on the light
   * bar until a relaunch (iPhone 12, 2026-10-01). Light -> dark worked because both agreed.
   *
   * THE LIST IS THE CALLER'S, never re-read here: `configure` takes `places` ONCE and draws, offers
   * and records that one list - see {@link configureOnce}. Answers the two colours it drew in, which
   * the caller records as held only once the plugin took the glyphs.
   */
  async function drawIcons(list: readonly AppPlace[]): Promise<string> {
    const normal = classColorHex(TAB_ICON_CLASSES.normal);
    const selected = classColorHex(TAB_ICON_CLASSES.selected);
    const colours = `${normal}/${selected}/${list.map((p) => p.id).join(',')}`;
    if (iconsDrawnIn === colours) return `${normal}/${selected}`;
    const drawn: typeof icons = {};
    for (const place of list) {
      const glyph = PLACE_ICONS[place.icon];
      drawn[place.id] = {
        normal: await lucideIconPng(glyph, normal),
        selected: await lucideIconPng(glyph, selected),
      };
    }
    icons = drawn;
    iconsDrawnIn = colours;
    return `${normal}/${selected}`;
  }

  /**
   * Bumped on every configuration. The plugin REBUILDS its items when configured, which clears
   * every badge on them - so the badge effect reads this and sends them all again.
   */
  let configurations = $state(0);
  /**
   * The place ids the plugin HOLDS as tabs, set once `configureTabBar` answered. `places` leads it
   * while a reconfiguration is in flight (the Mail gate opened, the glyphs are still drawing), and a
   * badge for a tab the bar does not have yet is refused with "unknown tab id" (iPhone 12,
   * `1.8.7-alpha.3`: `mail`, once per cold start).
   */
  let configuredIds = $state<string[]>([]);

  /**
   * ONE configuration of the bar: the places, both states of their glyphs in the CURRENT theme's
   * colours, and the current selection - and no `tint`, so the bar's glass keeps its own colour.
   * Idempotent on the plugin side - it updates the mounted bar in place.
   *
   * `places` IS READ ONCE, and that one list is drawn, offered and recorded as {@link configuredIds}.
   * It used to be read three times across the awaits (the glyphs, the items, the glyph lookup): the
   * Mail gate opening while the glyphs drew left `icons.mail` undefined, a TypeError, and the web
   * bar for the session (iPhone 12, 2026-12-01 to 12-04, four times in the in-app log).
   */
  async function configureOnce() {
    const list = places;
    const colours = await drawIcons(list);
    // Destroyed while the glyphs drew (a sign-out): configuring now would put a bar back over /login.
    if (destroyed) {
      Log.d('NativeTabBar', 'destroyed while the glyphs drew - not configured');
      return;
    }
    const drawn = icons;
    const active = activePlaceId;
    await configureTabBar({
      items: list.map((p) => ({
        id: p.id,
        title: '',
        image: drawn[p.id].normal,
        // The Canari patch (`patches/tauri-plugin-system-components`): the selected state's bitmap.
        selectedImage: drawn[p.id].selected,
      })),
      selectedId: list.some((p) => p.id === active) ? (active ?? undefined) : undefined,
    });
    sentBadges = {};
    coloursDrawn = colours;
    configuredIds = list.map((p) => p.id);
    Log.d('NativeTabBar', `configured: ${configuredIds.join(',')}`);
    configurations++;
  }

  /** The place ids the bar SHOULD offer, as one comparable key. */
  const wantedKey = $derived(places.map((p) => p.id).join(','));

  /** The configuration in flight: a second asker joins it rather than racing it to the plugin. */
  let configuring: Promise<void> | null = null;
  /** A configuration was asked for while one ran (the theme changed): one more pass is owed. */
  let configurationOwed = false;

  /**
   * (Re)configures the bar, ONE pass at a time, until what it holds is what it should offer.
   *
   * Serialised: two passes racing to the plugin could answer out of order and leave the OLDER list
   * recorded as held. A pass asked for meanwhile is owed and run after the current one; and a pass
   * that returns with `places` moved under it (the Mail gate opened or shut while the plugin
   * answered) is followed by another, decided from {@link configuredIds} - what the bar HOLDS - so
   * no window between the read and the answer can lose a change. It terminates: each pass records
   * the list it read, and the loop runs again only while that list is not the current one.
   */
  function configure(): Promise<void> {
    if (configuring) {
      configurationOwed = true;
      Log.d('NativeTabBar', 'a configuration is in flight - one more pass is owed after it');
      return configuring;
    }
    configuring = (async () => {
      try {
        do {
          configurationOwed = false;
          await configureOnce();
          if (!configurationOwed && wantedKey !== configuredIds.join(',')) {
            Log.d(
              'NativeTabBar',
              `places moved while configuring (${configuredIds.join(',')} -> ${wantedKey}) - again`
            );
            configurationOwed = true;
          }
        } while (configurationOwed && !destroyed);
      } finally {
        configuring = null;
      }
    })();
    return configuring;
  }

  const activePlaceId = $derived(resolveActivePlaceId(page.url.pathname));
  const shown = $derived(visible && !wide);

  /** The band the bar covers at the bottom of the viewport, as the plugin last measured it. */
  let insetPx = $state(0);

  /**
   * ONE measure, three consumers: the CSS reserve, `nativeTabBar.inset` (panels, toasts, sheets) and
   * `insetPx` (the guided tour's band) all take the SAME number, so none can disagree with another.
   * The measure is the plugin's answer, trusted as it is: a bar that measured short was read before
   * UIKit applied the home-indicator inset, and the answer is a re-read when that inset changes
   * (`watchSafeArea`), never a floor laid over a number nobody re-took.
   */
  async function publishInsets(reason: string) {
    Log.d('NativeTabBar', `measuring the bar (${reason})`);
    const { bottom } = await getTabBarInsets();
    insetPx = bottom;
    nativeTabBar.inset = bottom;
    document.documentElement.style.setProperty('--bottom-nav-reserve', `${bottom}px`);
    Log.d('NativeTabBar', `bottom inset ${bottom}px (${reason})`);
  }

  /**
   * RE-MEASURES WHEN THE SAFE AREA SETTLES. The plugin's measure is taken as the bar is configured and
   * can come back before the home-indicator inset is applied (49 instead of 83, owner's screenshots,
   * 2026-12-08), and nothing re-read it: `resize` does not fire when only the inset changes. A hidden
   * probe whose height IS the unpinned safe-area variable (the one reader of env(), app.css) is observed instead: its box changes exactly
   * when the inset does, so the bar is measured again on the very event that made the first read stale.
   * Returns the release.
   */
  function watchSafeArea(): () => void {
    if (typeof ResizeObserver === 'undefined') {
      Log.w('NativeTabBar', 'no ResizeObserver: the bar is measured on resize and show only');
      return () => {};
    }
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText =
      'position:fixed;left:0;bottom:0;width:1px;height:var(--safe-area-inset-bottom-unpinned,0px);' +
      'visibility:hidden;pointer-events:none';
    document.body.appendChild(probe);
    const observer = new ResizeObserver(() => {
      if (nativeTabBar.status === 'native') {
        void publishInsets('safe area changed').catch(logFailure('insets'));
      }
    });
    observer.observe(probe);
    return () => {
      observer.disconnect();
      probe.remove();
    };
  }

  onMount(() => {
    const media = window.matchMedia(WIDE_QUERY);
    wide = media.matches;
    const onWidth = (e: MediaQueryListEvent) => (wide = e.matches);
    media.addEventListener('change', onWidth);
    const onResize = () => {
      if (nativeTabBar.status === 'native')
        void publishInsets('resize').catch(logFailure('insets'));
    };
    window.addEventListener('resize', onResize);
    const releaseSafeArea = watchSafeArea();

    void (async () => {
      try {
        try {
          await configure();
        } catch (e) {
          // No pass ever reached the plugin: there is no native bar, and the catch below hands the
          // bottom to the web bar. One did: the bar on screen is valid, with its last good list - two
          // bars would be worse than the one, so the failed pass is accused and the bar stays native.
          if (configuredIds.length === 0) throw e;
          logPassFailure('mount')(e);
        }
        if (destroyed) {
          dropAfterDestroy();
          return;
        }
        listener = await onTabSelected(({ id }) => {
          const place = places.find((p) => p.id === id);
          Log.d('NativeTabBar', `tab selected: ${id}`);
          // A RE-TAP of the tab the reader is on is delivered like any tap (UITabBarDelegate
          // `didSelect` fires for the selected item too) and scrolls to the top instead.
          if (place && !handlePlaceTap(place.href, page.url.pathname)) {
            void goto(resolve(internalPath(place.href)));
          }
        });
        // Destroyed while the plugin answered: onDestroy found no listener to drop, so drop it here.
        if (destroyed) {
          dropAfterDestroy();
          return;
        }
        // The status bar tap, bridged by the patched plugin: the SAME action as the re-tap. A failure
        // here costs only that gesture, so it is logged and the bar stays native.
        statusBarListener = await onStatusBarTap(() => scrollPageToTop('status-bar')).catch((e) => {
          logFailure('status bar tap')(e);
          return null;
        });
        if (destroyed) {
          dropAfterDestroy();
          return;
        }
        nativeTabBar.status = 'native';
        await publishInsets('configured');
      } catch (e) {
        // Destroyed meanwhile: `nativeTabBar` is MODULE state, and `failed` written now would be
        // read by the NEXT mount (the sign-in after a sign-out), which never resets it - a web bar
        // under a working native one. The refusal is still said, and nothing falls back.
        if (destroyed) {
          console.error('[NativeTabBar] configuration refused after this bar was destroyed:', e);
          dropAfterDestroy();
          return;
        }
        // A FALLBACK IS A SIGNAL: the web bar comes back so the app keeps its navigation, and the
        // line says the native one is not there - on a build that was meant to have it.
        console.error(
          '[NativeTabBar] the native tab bar could not be configured - showing the web bar:',
          e
        );
        nativeTabBar.status = 'failed';
      }
    })();

    return () => {
      media.removeEventListener('change', onWidth);
      window.removeEventListener('resize', onResize);
      releaseSafeArea();
    };
  });

  onDestroy(() => {
    destroyed = true;
    dropListeners();
    if (nativeTabBar.status === 'native') {
      // THE BAR IS GONE, SO THE FACT SAYS SO. `nativeTabBar` is module state and outlives this
      // instance: left at `native`, the NEXT mount (sign-out to /login, then the sign-in's
      // callback page) ran its show / hide, interaction and badge effects before its own
      // `configure()` had answered, and the plugin refused each with "tab bar is not configured"
      // (iPhone 12, 2026-11-08: six WARN lines at the auth callback, and a Swift NOTICE with them).
      // Every effect already waits for `native`; it now waits for THIS mount's configuration.
      nativeTabBar.status = 'pending';
      nativeTabBar.inset = 0;
      void removeTabBar().catch(logFailure('remove'));
    }
    document.documentElement.style.removeProperty('--bottom-nav-reserve');
  });

  function logFailure(what: string) {
    return (e: unknown) => console.warn(`[NativeTabBar] ${what} failed:`, e);
  }

  /**
   * A configuration pass the plugin refused while the bar holds a valid one: ERROR, because the bar
   * now disagrees with `places` (or the theme) until the next change asks again - nothing retries it.
   */
  function logPassFailure(what: string) {
    return (e: unknown) =>
      console.error(
        `[NativeTabBar] ${what} configuration failed - the bar keeps ${configuredIds.join(',')}:`,
        e
      );
  }

  /**
   * Unregisters both plugin listeners, EACH ONCE: the handle is dropped before its `unregister` is
   * called, so `onDestroy` and the setup's destroyed return (which can both see one) never send it
   * twice. A refusal is an ERROR - a listener left registered fires into a destroyed instance.
   */
  function dropListeners() {
    for (const [what, handle] of [
      ['tab selection', listener],
      ['status bar tap', statusBarListener],
    ] as const) {
      if (!handle) continue;
      handle.unregister().catch((e: unknown) => {
        console.error(`[NativeTabBar] the ${what} listener could not be unregistered:`, e);
      });
    }
    listener = null;
    statusBarListener = null;
  }

  /**
   * The mount's setup found this instance destroyed. `onDestroy` ran while the status was still
   * `pending`, so it dropped no listener and removed no bar: both are done here - a bar the plugin
   * holds would otherwise stay drawn over /login.
   */
  function dropAfterDestroy() {
    dropListeners();
    if (configuredIds.length > 0) {
      Log.d('NativeTabBar', 'destroyed during setup - the configured bar is removed');
      void removeTabBar().catch(logFailure('remove'));
    }
  }

  // Shown / hidden with the layout's rule, and the reserve re-read: a hidden bar covers nothing.
  // Sequenced like the interaction switch (`invokeSequenced`): a hide quickly followed by a show
  // (the keyboard closing as a conversation opens) may otherwise reach UIKit in the reverse order.
  $effect(() => {
    if (nativeTabBar.status !== 'native') return;
    const show = shown;
    void invokeSequenced(show ? 'showTabBar' : 'hideTabBar')
      .answered.then(() => publishInsets('shown'))
      .catch(logFailure(show ? 'show' : 'hide'));
  });

  // The selection follows the ROUTE, not only the taps. `selectTab` cannot clear a selection, so a
  // page outside the four places (a profile, the calendar) keeps the last one lit.
  $effect(() => {
    if (nativeTabBar.status !== 'native') return;
    const active = activePlaceId;
    // A tab the bar HOLDS: `places` leads it while a reconfiguration is in flight, and `selectTab`
    // for a tab not there yet is refused (a cold start from a mail notification lands on /mail).
    if (!active || !configuredIds.includes(active)) return;
    void selectTab(active).catch(logFailure('select'));
  });

  // The places differ from what the bar HOLDS (the Mail tab's gate opened or shut): configured again.
  // Compared with `configuredIds`, never with the first value this effect saw - that value belonged
  // to no configuration, and a gate opening between the mount's read and `native` was recorded as
  // already configured: four tabs for the session (iPhone 12, `1.9.0-alpha.2`). A change during a
  // pass is the pass's own to catch (`configure`), so this only acts once the bar is native.
  $effect(() => {
    const wanted = wantedKey;
    const held = configuredIds.join(',');
    if (nativeTabBar.status !== 'native' || wanted === held) return;
    Log.d('NativeTabBar', `places (${wanted}) differ from the bar's (${held}) - reconfiguring`);
    untrack(() => void configure().catch(logPassFailure('re-place')));
  });

  // The theme decides both colours (the text colour, and `accent-icon`), so a theme change redraws
  // the glyphs and reconfigures the bar - decided against the colours the held glyphs were DRAWN in,
  // never against a first value this effect saw (the DOM and the store may disagree at mount).
  $effect(() => {
    void themeStore.isDark;
    if (nativeTabBar.status !== 'native') return;
    const colours = untrack(currentColours);
    if (colours === coloursDrawn) return;
    Log.d(
      'NativeTabBar',
      `colours ${colours} differ from the glyphs' (${coloursDrawn}) - redrawing`
    );
    untrack(() => void configure().catch(logPassFailure('re-colour')));
  });

  /**
   * THE TABS A GUIDED TOUR POINTS AT (docs/wiki/frontend/guided-help.md). They are drawn above the
   * WebView, so no page element is a tab: each place registers the BAND the bar covers, under the id
   * the web bar's tab carries (`nav.<place>`), and the bubble's icon names which tab it means. The
   * plugin gives the band's height, not where each item sits - a slice per item would be a guess
   * about the iOS 26 floating pill. Registered only while the bar is on screen.
   */
  $effect(() => {
    if (nativeTabBar.status !== 'native' || !shown || insetPx <= 0) return;
    const band = insetPx;
    const rect = () => ({
      left: 0,
      top: window.innerHeight - band,
      width: window.innerWidth,
      height: band,
    });
    const releases = places.map((p) => registerGuideRegion(`nav.${p.id}`, rect));
    return () => releases.forEach((release) => release());
  });

  /**
   * NO TOUCH UNDER A MODAL WEB LAYER (iPhone 12, `1.6.3-alpha.7`). The bar is drawn above the WebView,
   * so the guided tour's backdrop cannot cover it, and a tap on a tab left the tour and navigated.
   * While the backdrop is on screen the plugin is told to take no touch (the Canari patch
   * `set_tab_bar_interactive`); the bar stays drawn, because the tour's steps point at its band.
   *
   * SENT AFTER EVERY CONFIGURATION, whatever it was before: the plugin resets the bar to interactive
   * when configured, and its overlay OUTLIVES a WebView reload - a page reloaded under the backdrop
   * would otherwise leave a bar that takes no touch, with this side believing it never blocked it.
   * Recorded as sent only once the plugin ANSWERED, so a failed call is retried on the next change;
   * every call carries a rising `seq` (`invokeSequenced`), because the command is async and two
   * quick toggles may reach the main queue out of order - Swift drops an older one arriving last.
   */
  /** The `seq` of the newest interaction call, so only ITS answer records the state as sent. */
  let interactiveSeq = 0;
  let sentInteractive: { configuration: number; interactive: boolean } | null = null;
  $effect(() => {
    const configuration = configurations;
    if (nativeTabBar.status !== 'native') return;
    const interactive = !modalWebLayer.covering;
    if (
      sentInteractive?.configuration === configuration &&
      sentInteractive.interactive === interactive
    ) {
      return;
    }
    Log.d(
      'NativeTabBar',
      `interactive=${interactive} (modal web layer ${interactive ? 'gone' : 'up'})`
    );
    const { seq, answered } = invokeSequenced('setTabBarInteractive', { interactive });
    interactiveSeq = seq;
    answered.then(
      () => {
        if (seq === interactiveSeq) sentInteractive = { configuration, interactive };
      },
      logFailure(interactive ? 'interaction restore' : 'interaction block')
    );
  });

  // The unread dot: an EMPTY badge value is UIKit's dot, the web bar's dot - never a count.
  $effect(() => {
    void configurations;
    if (nativeTabBar.status !== 'native') return;
    // Only the tabs the bar holds: a place added by a reconfiguration still in flight is sent its
    // badge by the effect run that the configuration's own answer triggers.
    for (const place of places) {
      if (!configuredIds.includes(place.id)) continue;
      const value =
        placeBadge(place.id, place.id === activePlaceId).kind === 'new' ? '' : undefined;
      if (place.id in sentBadges && sentBadges[place.id] === value) continue;
      sentBadges[place.id] = value;
      void setBadge(place.id, value).catch(logFailure('badge'));
    }
  });
</script>
