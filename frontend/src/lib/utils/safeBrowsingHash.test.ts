import { describe, expect, it } from 'vitest';
import {
  canonicalizeBytes,
  canonicalizeUrl,
  canonicalUrlText,
  hashLink,
  normalizeIpv4,
  sha256Hex,
  urlExpressions,
} from './safeBrowsingHash';

/**
 * Google's published examples (https://developers.google.com/safe-browsing/v4/urls-hashing):
 * canonicalisation, then the expressions of a link, then SHA-256. A listing is matched by exact
 * bytes, so one wrong escape means a dangerous link is never found - these pin the rules.
 */
const CANONICAL: Array<[string, string]> = [
  ['http://host/%25%32%35', 'http://host/%25'],
  ['http://host/%25%32%35%25%32%35', 'http://host/%25%25'],
  ['http://host/%2525252525252525', 'http://host/%25'],
  ['http://host/asdf%25%32%35asd', 'http://host/asdf%25asd'],
  ['http://host/%%%25%32%35asd%%', 'http://host/%25%25%25asd%25%25'],
  ['http://www.google.com/', 'http://www.google.com/'],
  [
    'http://%31%36%38%2e%31%38%38%2e%39%39%2e%32%36/%2E%73%65%63%75%72%65/%77%77%77%2E%65%62%61%79%2E%63%6F%6D/',
    'http://168.188.99.26/.secure/www.ebay.com/',
  ],
  ['http://3279880203/blah', 'http://195.127.0.11/blah'],
  ['http://www.google.com/blah/..', 'http://www.google.com/'],
  ['www.google.com/', 'http://www.google.com/'],
  ['www.google.com', 'http://www.google.com/'],
  ['http://www.evil.com/blah#frag', 'http://www.evil.com/blah'],
  ['http://www.GOOgle.com/', 'http://www.google.com/'],
  ['http://www.google.com.../', 'http://www.google.com/'],
  ['http://www.google.com/foo\tbar\rbaz\n2', 'http://www.google.com/foobarbaz2'],
  ['http://www.google.com/q?', 'http://www.google.com/q?'],
  ['http://www.google.com/q?r?', 'http://www.google.com/q?r?'],
  ['http://www.google.com/q?r?s', 'http://www.google.com/q?r?s'],
  ['http://evil.com/foo#bar#baz', 'http://evil.com/foo'],
  ['http://evil.com/foo;', 'http://evil.com/foo;'],
  ['http://evil.com/foo?bar;', 'http://evil.com/foo?bar;'],
  ['http://notrailingslash.com', 'http://notrailingslash.com/'],
  ['http://www.gotaport.com:1234/', 'http://www.gotaport.com/'],
  ['  http://www.google.com/  ', 'http://www.google.com/'],
  ['http:// leadingspace.com/', 'http://%20leadingspace.com/'],
  ['http://%20leadingspace.com/', 'http://%20leadingspace.com/'],
  ['%20leadingspace.com/', 'http://%20leadingspace.com/'],
  ['https://www.securesite.com/', 'http://www.securesite.com/'],
  ['http://host.com/ab%23cd', 'http://host.com/ab%23cd'],
  ['http://host.com//twoslashes?more//slashes', 'http://host.com/twoslashes?more//slashes'],
];

describe('canonicalizeUrl, against the published examples', () => {
  it.each(CANONICAL)('%j -> %s', (input, expected) => {
    expect(canonicalUrlText(canonicalizeUrl(input))).toBe(expected);
  });

  it('escapes a raw byte that is no UTF-8 text, as Google does', () => {
    // http://\x01\x80.com/ -> http://%01%80.com/
    const bytes = [...'http://']
      .map((c) => c.charCodeAt(0))
      .concat(
        [0x01, 0x80],
        [...'.com/'].map((c) => c.charCodeAt(0))
      );
    expect(canonicalUrlText(canonicalizeBytes(bytes))).toBe('http://%01%80.com/');
  });

  it('drops the user info', () => {
    expect(canonicalUrlText(canonicalizeUrl('http://user:pass@Example.com:8080/x'))).toBe(
      'http://example.com/x'
    );
  });
});

describe('normalizeIpv4', () => {
  it('reads decimal, octal and hex forms', () => {
    expect(normalizeIpv4('3279880203')).toBe('195.127.0.11');
    expect(normalizeIpv4('0303.0177.0.013')).toBe('195.127.0.11');
    expect(normalizeIpv4('0xC3.0x7F.0.0xB')).toBe('195.127.0.11');
  });

  it('refuses a name and an overflowing part', () => {
    expect(normalizeIpv4('example.com')).toBeNull();
    expect(normalizeIpv4('1.2.3.256')).toBeNull();
    expect(normalizeIpv4('4294967296')).toBeNull();
  });
});

describe('urlExpressions, against the published examples', () => {
  it('http://a.b.c/1/2.html?param=1', () => {
    expect(urlExpressions('http://a.b.c/1/2.html?param=1')).toEqual([
      'a.b.c/1/2.html?param=1',
      'a.b.c/1/2.html',
      'a.b.c/',
      'a.b.c/1/',
      'b.c/1/2.html?param=1',
      'b.c/1/2.html',
      'b.c/',
      'b.c/1/',
    ]);
  });

  it('http://a.b.c.d.e.f.g/1.html keeps the last five components', () => {
    expect(urlExpressions('http://a.b.c.d.e.f.g/1.html')).toEqual([
      'a.b.c.d.e.f.g/1.html',
      'a.b.c.d.e.f.g/',
      'c.d.e.f.g/1.html',
      'c.d.e.f.g/',
      'd.e.f.g/1.html',
      'd.e.f.g/',
      'e.f.g/1.html',
      'e.f.g/',
      'f.g/1.html',
      'f.g/',
    ]);
  });

  it('http://1.2.3.4/1/ never strips an address', () => {
    expect(urlExpressions('http://1.2.3.4/1/')).toEqual(['1.2.3.4/1/', '1.2.3.4/']);
  });

  it('never exceeds 30 expressions, the bound the server enforces', () => {
    expect(urlExpressions('http://a.b.c.d.e.f.g/1/2/3/4/5/6.html?q=1').length).toBeLessThanOrEqual(
      30
    );
  });
});

describe('hashing', () => {
  it('is SHA-256, lowercase hex (the FIPS "abc" vector)', async () => {
    expect(await sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('hashes an internationalised address as its punycode form, which is what Google lists', async () => {
    const unicode = await hashLink('https://b\u00fccher.example/caf\u00e9');
    const ascii = await hashLink('https://xn--bcher-kva.example/caf%C3%A9');
    expect([...unicode.full].sort()).toEqual([...ascii.full].sort());
  });

  it('keeps full hashes and sends only 4-byte prefixes', async () => {
    const { full, prefixes } = await hashLink('http://a.b.c/1/2.html?param=1');
    expect(full.size).toBe(8);
    expect(prefixes.every((p) => /^[0-9a-f]{8}$/.test(p))).toBe(true);
    for (const hash of full) expect(prefixes).toContain(hash.slice(0, 8));
  });
});
