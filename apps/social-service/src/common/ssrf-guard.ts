import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { lookup as dnsLookupPromise } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * The address classes a server-side fetch of a stranger's URL must never reach (SSRF, CWE-918):
 * loopback, RFC 1918, carrier-grade NAT, link-local (the cloud metadata endpoint included),
 * multicast, reserved, and every IPv6 form that embeds one of them.
 *
 * This MIRRORS `apps/chat-delivery-service/src/utils/url-guard.ts` (the link-preview fetcher's
 * guard): each service ships alone and shares no source with another, so the classification is
 * copied, and `ssrf-guard.spec.ts` carries the same address table as `url-guard.spec.ts`. A change
 * to one table is made in both.
 */

/** True for an IPv4 address a server fetch must never reach. Unparseable counts as private. */
function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4) return true;
  if (parts.some((part) => Number.isNaN(part) || part < 0 || part > 255)) return true;
  const [a, b, c] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && b >= 18 && b <= 19) ||
    a >= 224
  );
}

/** The IPv4 embedded in a mapped, compatible or NAT64 IPv6 address (either notation), else null. */
function embeddedIpv4(normalized: string): string | null {
  const match = /^(?:::ffff:|::|64:ff9b::)(.+)$/.exec(normalized);
  if (!match) return null;
  const rest = match[1];
  if (isIP(rest) === 4) return rest;
  const hextets = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
  if (!hextets) return null;
  const high = Number.parseInt(hextets[1], 16);
  const low = Number.parseInt(hextets[2], 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/**
 * IPv6 ranges a server fetch must never reach, beyond the prefixes tested by hand below: 6to4
 * (2002::/16, refused whole rather than unwrapped: nothing legitimate is served from it), local-use
 * NAT64 (64:ff9b:1::/48), deprecated site-local (fec0::/10), Teredo (2001::/32), the discard prefix
 * (100::/64) and documentation (2001:db8::/32). A `BlockList` parses any textual form of an address.
 */
const BLOCKED_IPV6 = new BlockList();
for (const [network, prefix] of [
  ['2002::', 16],
  ['64:ff9b:1::', 48],
  ['fec0::', 10],
  ['2001::', 32],
  ['100::', 64],
  ['2001:db8::', 32],
] as const) {
  BLOCKED_IPV6.addSubnet(network, prefix, 'ipv6');
}

/** True for an IPv6 address a server fetch must never reach. */
function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split('%')[0];
  const mapped = embeddedIpv4(normalized);
  if (mapped) return isPrivateIpv4(mapped);
  return (
    normalized === '::' ||
    normalized === '::1' ||
    /^f[cd]/.test(normalized) ||
    /^fe[89ab]/.test(normalized) ||
    normalized.startsWith('ff') ||
    (isIP(normalized) === 6 ? BLOCKED_IPV6.check(normalized, 'ipv6') : true)
  );
}

/** True when `ip` (IPv4 or IPv6) is an address a server-side fetch must never reach. */
export function isPrivateIpAddress(ip: string): boolean {
  return ip.includes(':') ? isPrivateIpv6(ip) : isPrivateIpv4(ip);
}

/** The host the WHATWG parser keeps bracketed for IPv6, without its brackets. */
export function unbracketHost(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

/** Thrown when a resolution lands on a private address, or a host name is itself one. */
export class PrivateAddressError extends Error {
  constructor(readonly host: string) {
    super(`blocked private address for host ${host}`);
    this.name = 'PrivateAddressError';
  }
}

/** The pre-flight resolution may not wait longer than this (a pending lookup cannot be cancelled). */
export const DNS_PREFLIGHT_MS = 3000;

/** Rejects with an `ETIMEOUT` error when `pending` does not settle in `ms`; the timer never outlives it. */
function withDeadline<T>(pending: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('dns resolution deadline'), { code: 'ETIMEOUT' })),
      ms
    );
  });
  return Promise.race([pending, late]).finally(() => clearTimeout(timer));
}

/**
 * Resolves `hostname` and throws {@link PrivateAddressError} when ANY answer is private. This is the
 * pre-flight check; the connect-time check is {@link ssrfSafeLookup}, which pins the socket to the
 * validated address so a DNS answer that changes between the two cannot slip through.
 */
export async function assertHostIsPublic(
  hostname: string,
  resolve: (host: string) => Promise<Pick<LookupAddress, 'address'>[]> = (host) =>
    dnsLookupPromise(host, { all: true }),
  timeoutMs: number = DNS_PREFLIGHT_MS
): Promise<void> {
  const host = unbracketHost(hostname.toLowerCase());
  if (host === 'localhost' || host.endsWith('.localhost')) throw new PrivateAddressError(host);
  if (isIP(host)) {
    if (isPrivateIpAddress(host)) throw new PrivateAddressError(host);
    return;
  }
  const answers = await withDeadline(resolve(host), timeoutMs);
  if (answers.length === 0) throw new PrivateAddressError(host);
  for (const entry of answers) {
    if (isPrivateIpAddress(entry.address)) throw new PrivateAddressError(host);
  }
}

/**
 * A `dns.lookup` drop-in that rejects any resolution touching a private address. Handed to the
 * socket as its `lookup`, so the address the connection uses IS the one validated (closing the
 * DNS-rebinding window between the pre-flight check and the connect). Honours both callback shapes.
 */
export function ssrfSafeLookup(
  hostname: string,
  options: LookupOptions,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number
  ) => void
): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) {
      callback(err, '', 0);
      return;
    }
    for (const entry of addresses) {
      if (isPrivateIpAddress(entry.address)) {
        callback(
          Object.assign(new Error(`Blocked connection to private address for host ${hostname}`), {
            code: 'ESSRFBLOCKED',
          }),
          '',
          0
        );
        return;
      }
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}
