import { platform, version } from '@tauri-apps/plugin-os';
import { OIDC_MOBILE_HTTPS_REDIRECT_URI } from '$lib/mobile/appSiteAssociation';

/**
 * Whether the two server halves of the `https` sign-in return are live: the association file that
 * names the callback, and the redirect URI on the dev provider. BOTH SHIP WITH A STABLE (the web
 * deploy and the blueprint apply), so until one carries them a build that sent the URI would be
 * answered "Redirect URI Error". Turned on in its own change after that stable
 * (docs/wiki/frontend/modules/auth.md, "The phone sign-in's https return").
 */
export const HTTPS_SIGN_IN_SERVED: boolean = false;

/**
 * The client id of `miconnect-canari-dev`, the one provider that registers the `https` redirect URI
 * (`50-providers.yaml`; public there). The local and production providers do not, so a build of
 * theirs would be answered "Redirect URI Error".
 */
export const HTTPS_SIGN_IN_PROVIDER_CLIENT_ID = '6cNHJotTO9THNMewP4vCO3O6aRLsNTSqKRuQjv4o';

/** The first iOS whose `ASWebAuthenticationSession` takes an `https` callback. */
const IOS_HTTPS_CALLBACK: readonly [number, number] = [17, 4];

/** What decides which return a phone sign-in asks for. */
export interface SignInCallbackFacts {
  served: boolean;
  /**
   * The build is signed with a key the association files list (`VITE_APP_LINK_VERIFIED_BUILD`,
   * written by `native-frontend-env.sh` for pre-releases). A local or `--debug` build is not, and
   * its App Link would not open it.
   */
  verifiedBuild: boolean;
  /** The OIDC client id the build signs in with (`VITE_AUTHENTIK_CLIENT_ID`). */
  providerClientId: string;
  os: string;
  osVersion: string;
}

/** Whether `osVersion` (`18`, `17.4.1`) is at least iOS 17.4; `false` when it does not read. */
function iosTakesHttpsCallback(osVersion: string): boolean {
  const match = /^(\d+)(?:\.(\d+))?/.exec(osVersion.trim());
  if (!match) {
    console.warn(`[auth] iOS version does not read (${osVersion}): the custom scheme is used`);
    return false;
  }
  const [major, minor] = [Number(match[1]), Number(match[2] ?? 0)];
  const [wantMajor, wantMinor] = IOS_HTTPS_CALLBACK;
  return major > wantMajor || (major === wantMajor && minor >= wantMinor);
}

/**
 * The `https` return is asked for once served, by a build signed with a listed key against the dev
 * provider: Android, and iOS from 17.4. Below it the custom scheme stays (decision in auth.md).
 */
export function choosesHttpsSignInCallback(facts: SignInCallbackFacts): boolean {
  if (!facts.served || !facts.verifiedBuild) return false;
  if (facts.providerClientId !== HTTPS_SIGN_IN_PROVIDER_CLIENT_ID) return false;
  if (facts.os === 'android') return true;
  return facts.os === 'ios' && iosTakesHttpsCallback(facts.osVersion);
}

/**
 * {@link choosesHttpsSignInCallback} on this device. Deterministic for one install, so the start of a
 * sign-in and the redemption of its code name the same redirect URI. Mobile Tauri only.
 *
 * @param served {@link HTTPS_SIGN_IN_SERVED}; a parameter so a test can read the device's facts.
 */
export function usesHttpsSignInCallback(served: boolean = HTTPS_SIGN_IN_SERVED): boolean {
  if (!served) return false;
  const https = choosesHttpsSignInCallback({
    served,
    verifiedBuild: import.meta.env.VITE_APP_LINK_VERIFIED_BUILD === 'true',
    providerClientId: (import.meta.env.VITE_AUTHENTIK_CLIENT_ID as string | undefined) ?? '',
    os: platform(),
    osVersion: version(),
  });
  console.info(`[auth] sign-in return: ${https ? 'https' : 'custom scheme'}`);
  return https;
}

/**
 * The redirect URI the iOS session must be TOLD to watch for, or `undefined`: Android's App Link
 * needs no telling, and the custom scheme is the plugin's default.
 */
export function nativeHttpsCallback(redirectUri: string): string | undefined {
  if (redirectUri !== OIDC_MOBILE_HTTPS_REDIRECT_URI) return undefined;
  return platform() === 'ios' ? redirectUri : undefined;
}
