import { ECOSYSTEM_SITES, type EcosystemSite } from '$lib/navigation/ecosystemSites';
import { destIsAllowed } from '$lib/navigation/handoffDest';
import type { AppPath } from '$lib/utils/internalPath';
import { Log } from '$lib/utils/Log';

/** The query parameter of `/ecosystem/<site>` that names the path to land on. */
export const ECOSYSTEM_TAP_DEST_PARAM = 'dest';

/** What the tap route opens: a registered site and one path of its allowlist. */
export interface EcosystemTapTarget {
  site: EcosystemSite;
  dest: string;
}

/**
 * Reads `/ecosystem/<site>?dest=<path>` - the page a notification tap lands on (the MiGallery "new
 * photos" push names `/ecosystem/migallery?dest=/mes-photos`) - into a site and a destination, or
 * null (said at info, the shape only) when it is neither a registered site nor a path of that
 * site's `dests` allowlist. A missing `dest` is the site's home.
 *
 * THE LINK IS UNTRUSTED INPUT: a push payload or a link someone wrote reaches this route, so it can
 * name neither a site nor a path the registry did not vouch for. The same allowlist then guards the
 * mint ({@link openEcosystemSite} passes `dest` to core-service, which checks its own copy).
 */
export function ecosystemTapTarget(
  siteParam: string | null | undefined,
  destParam: string | null | undefined
): EcosystemTapTarget | null {
  Log.d('ecosystemTap.target', { site: siteParam, hasDest: Boolean(destParam) });
  const site = ECOSYSTEM_SITES.find((s) => s.id === siteParam);
  if (!site) {
    Log.w(
      'ecosystemTap',
      `the tap names no registered site (${String(siteParam)}) - sent to the notifications list; a link from our own push should never miss, so the registry or the server link has drifted`
    );
    return null;
  }
  const dest = destParam || '/';
  if (!destIsAllowed(dest, site.dests)) {
    Log.w(
      'ecosystemTap',
      `the tap names a path off ${site.id}'s allowlist - sent to the list; a link from our own push should never miss, so the registry or the server link has drifted`
    );
    return null;
  }
  return { site, dest };
}

/**
 * The app route a tap on `site` / `dest` opens. `dest` is encoded whole, so a `/` or a `?` in it
 * can never become part of the route.
 */
export function ecosystemTapRoute(site: EcosystemSite['id'], dest: string): AppPath {
  return `/ecosystem/${encodeURIComponent(site)}?${ECOSYSTEM_TAP_DEST_PARAM}=${encodeURIComponent(dest)}`;
}
