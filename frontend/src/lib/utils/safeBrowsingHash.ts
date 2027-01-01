import { Log } from '$lib/utils/Log';

/**
 * The device half of the partial-hash Safe Browsing check (owner, 2026-12-30, "the server sees
 * less"): the link is CANONICALISED, expanded into every host and path expression Google may list it
 * under, hashed with SHA-256, and only the first 4 bytes of each hash leave the device. The rules are
 * Google's own, https://developers.google.com/safe-browsing/v4/urls-hashing, followed to the letter
 * because a listing is matched by the exact bytes of an expression, so a canonicalisation that
 * differs in one escape silently never matches.
 *
 * The work is done on BYTES, as Google's is: `http://\x01\x80.com/` holds a byte that is no UTF-8
 * text, and a string pipeline would turn it into two others.
 */

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const HEX_PAIR = /^[0-9a-fA-F]{2}$/;
const PERCENT = '%';

const textEncoder = new TextEncoder();

/** A "binary string": one character per BYTE (0-255), so no step re-interprets a byte as text. */
function toBinary(bytes: ArrayLike<number>): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

/** Lower-cases A-Z only: `toLowerCase` would also fold bytes such as 0xC0, which are data here. */
function asciiLowerCase(text: string): string {
  return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** One pass of percent-unescaping: `%XX` becomes its byte, anything else is kept as it is. */
function unescapeOnce(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === PERCENT && HEX_PAIR.test(text.slice(i + 1, i + 3))) {
      out += String.fromCharCode(Number.parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      out += text[i];
    }
  }
  return out;
}

/** Unescapes until nothing changes: `%25%32%35` is `%25` is `%`, however many times it was wrapped. */
function unescapeFully(text: string): string {
  let current = text;
  for (;;) {
    const next = unescapeOnce(current);
    if (next.length === current.length) return next;
    current = next;
  }
}

/** Escapes bytes at or below 32, at or above 127, and `#` and `%`, as `%XX` in upper case. */
function escapeBinary(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const byte = text.charCodeAt(i);
    out +=
      byte <= 32 || byte >= 127 || byte === 0x23 || byte === 0x25
        ? `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
        : text[i];
  }
  return out;
}

/** Whole numbers the way an address part may be written: `0x` hex, a leading `0` octal, else decimal. */
function parseAddressPart(part: string): number | null {
  if (part === '') return null;
  if (/^0[xX][0-9a-fA-F]*$/.test(part)) return part.length === 2 ? 0 : Number.parseInt(part, 16);
  if (/^0[0-7]*$/.test(part)) return Number.parseInt(part, 8) || 0;
  if (/^[1-9][0-9]*$/.test(part)) return Number.parseInt(part, 10);
  return null;
}

/**
 * An IPv4 address written in any of its legal ways (`3279880203`, `0xC3.0x7F.0.0xB`, `0303.0177.0.013`)
 * as dotted decimal, or null when the host is not one. Google lists the dotted form only.
 */
export function normalizeIpv4(host: string): string | null {
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const numbers = parts.map(parseAddressPart);
  if (numbers.some((n) => n === null)) return null;
  const values = numbers as number[];
  const last = values[values.length - 1];
  const head = values.slice(0, -1);
  if (head.some((n) => n > 255)) return null;
  const room = 256 ** (4 - head.length);
  if (last >= room) return null;
  const bytes = [...head];
  let rest = last;
  const tail: number[] = [];
  for (let i = 0; i < 4 - head.length; i += 1) {
    tail.unshift(rest % 256);
    rest = Math.floor(rest / 256);
  }
  bytes.push(...tail);
  return bytes.join('.');
}

/** The path with `.` and `..` resolved and repeated slashes collapsed, keeping a trailing slash. */
function resolvePath(path: string): string {
  const segments = path.split('/');
  const kept: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') kept.pop();
    else kept.push(segment);
  }
  const last = segments[segments.length - 1];
  const trailing = last === '' || last === '.' || last === '..';
  const joined = `/${kept.join('/')}`;
  return trailing && kept.length > 0 ? `${joined}/` : joined;
}

/** What a link canonicalises to, in parts: the host, the path and the query (`null` = none, `''` = a bare `?`). */
export interface CanonicalUrl {
  host: string;
  path: string;
  query: string | null;
}

/**
 * Google's canonicalisation of a link, from its raw bytes. A link with no scheme is read as `http`,
 * the scheme itself never takes part in a hash, and the port, the user info and the fragment are dropped.
 */
export function canonicalizeBytes(input: ArrayLike<number>): CanonicalUrl {
  // ASCII whitespace only: `String.trim` would also eat the byte 0xA0, which is data here.
  let text = toBinary(input)
    .replace(/^[ \t\r\n\v\f]+|[ \t\r\n\v\f]+$/g, '')
    .replace(/[\t\r\n]/g, '');
  text = text.replace(SCHEME, '');
  const fragment = text.indexOf('#');
  if (fragment >= 0) text = text.slice(0, fragment);

  const whole = unescapeFully(text);

  const hostEnd = whole.search(/[/?]/);
  let authority = hostEnd < 0 ? whole : whole.slice(0, hostEnd);
  const rest = hostEnd < 0 ? '' : whole.slice(hostEnd);

  const at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.slice(at + 1);
  authority = authority.replace(/:[0-9]*$/, '');

  let host = asciiLowerCase(authority)
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.{2,}/g, '.');
  host = normalizeIpv4(host) ?? host;

  const queryAt = rest.indexOf('?');
  const rawPath = queryAt < 0 ? rest : rest.slice(0, queryAt);
  const query = queryAt < 0 ? null : rest.slice(queryAt + 1);

  return {
    host: escapeBinary(host),
    path: escapeBinary(resolvePath(rawPath === '' ? '/' : rawPath)),
    query: query === null ? null : escapeBinary(query),
  };
}

/** {@link canonicalizeBytes} of a string, read as UTF-8 the way a browser sends it. */
export function canonicalizeUrl(url: string): CanonicalUrl {
  return canonicalizeBytes(textEncoder.encode(url));
}

/** The canonical form as Google prints it, for the published examples to be asserted against. */
export function canonicalUrlText(url: CanonicalUrl): string {
  return `http://${url.host}${url.path}${url.query === null ? '' : `?${url.query}`}`;
}

/**
 * Every `host/path` expression a link may be listed under: the exact host and up to four suffixes of
 * its last five components (never the bare TLD, never for an address), crossed with the exact path
 * and query, the exact path alone, and the root plus up to three directory prefixes.
 */
export function urlExpressions(url: string): string[] {
  const { host, path, query } = canonicalizeUrl(url);

  const hosts = [host];
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const parts = host.split('.');
    for (let take = Math.min(parts.length - 1, 5); take >= 2; take -= 1) {
      const suffix = parts.slice(-take).join('.');
      if (!hosts.includes(suffix)) hosts.push(suffix);
    }
  }

  const paths: string[] = [];
  if (query !== null) paths.push(`${path}?${query}`);
  paths.push(path);
  paths.push('/');
  const directories = path.split('/').slice(1, -1);
  let prefix = '/';
  for (const directory of directories.slice(0, 3)) {
    prefix += `${directory}/`;
    paths.push(prefix);
  }

  const out: string[] = [];
  for (const h of hosts) {
    for (const p of paths) {
      const expression = `${h}${p}`;
      if (!out.includes(expression)) out.push(expression);
    }
  }
  return out;
}

/** SHA-256 of an expression, as 64 lowercase hex characters. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A link's expressions hashed: what the device keeps, and the 4-byte prefixes it may send. */
export interface LinkHashes {
  /** Every full hash of the link, lowercase hex: the device compares what the server returns to these. */
  full: Set<string>;
  /** The distinct 4-byte prefixes, 8 lowercase hex characters each. */
  prefixes: string[];
}

/**
 * The link as the browser's URL parser writes it: an internationalised host becomes its punycode form and
 * a non-ASCII path its percent-encoded UTF-8, which is what Google lists (it never lists raw UTF-8).
 * Canonicalisation alone would escape the bytes of `b\u00fccher.example` but never punycode them, so a
 * listed IDN address would be missed. A string the parser refuses is hashed as written.
 */
function browserNormalised(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/** Hashes every expression of `url`; nothing here leaves the device. */
export async function hashLink(url: string): Promise<LinkHashes> {
  const expressions = urlExpressions(browserNormalised(url));
  Log.d('safeBrowsingHash', `${expressions.length} expression(s) to hash`);
  const full = new Set(await Promise.all(expressions.map(sha256Hex)));
  const prefixes = [...new Set([...full].map((hash) => hash.slice(0, 8)))];
  return { full, prefixes };
}
