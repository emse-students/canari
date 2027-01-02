import { platform, version } from '@tauri-apps/plugin-os';
import { OIDC_MOBILE_HTTPS_REDIRECT_URI } from '$lib/mobile/appSiteAssociation';
import { signInHostVerification, type HostVerification } from '$lib/services/customTabsCommands';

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
  /** The OIDC client id the build signs in with (`VITE_AUTHENTIK_CLIENT_ID`). */
  providerClientId: string;
  /**
   * Android's verdict on the sign-in host for THIS install (`signInHostVerification`), read at run
   * time: one build is signed by Play and, for the GitHub APK, by the upload key, and only a key the
   * association files list gets the App Link. Not read on iOS, whose associated domains are bound to
   * the team-signed build.
   */
  hostVerification: HostVerification;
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
 * The `https` return is asked for once served, against the dev provider: on Android where the system
 * verified the host for this install, on iOS from 17.4. Anything else keeps the custom scheme
 * (decision in auth.md).
 */
export function choosesHttpsSignInCallback(facts: SignInCallbackFacts): boolean {
  if (!facts.served) return false;
  if (facts.providerClientId !== HTTPS_SIGN_IN_PROVIDER_CLIENT_ID) return false;
  if (facts.os === 'android') return facts.hostVerification === 'verified';
  return facts.os === 'ios' && iosTakesHttpsCallback(facts.osVersion);
}

/**
 * {@link choosesHttpsSignInCallback} on this device. The answer can change between two calls (the
 * member turns link opening off), so the caller keeps the redirect URI it sent and redeems with that
 * one. Mobile Tauri only.
 *
 * @param served {@link HTTPS_SIGN_IN_SERVED}; a parameter so a test can read the device's facts.
 */
export async function usesHttpsSignInCallback(
  served: boolean = HTTPS_SIGN_IN_SERVED
): Promise<boolean> {
  if (!served) return false;
  const os = platform();
  const https = choosesHttpsSignInCallback({
    served,
    providerClientId: (import.meta.env.VITE_AUTHENTIK_CLIENT_ID as string | undefined) ?? '',
    os,
    osVersion: version(),
    hostVerification:
      os === 'android'
        ? await signInHostVerification(new URL(OIDC_MOBILE_HTTPS_REDIRECT_URI).host)
        : 'unknown',
  });
  console.info(`[auth] sign-in return on ${os}: ${https ? 'https' : 'custom scheme'}`);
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
