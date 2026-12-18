import {
  PrivateAddressError,
  assertHostIsPublic,
  isPrivateIpAddress,
  ssrfSafeLookup,
} from './ssrf-guard';

describe('isPrivateIpAddress (the table chat-delivery url-guard.spec.ts holds)', () => {
  it('flags loopback, RFC 1918, link-local, metadata, CGNAT, wildcard, multicast and reserved IPv4', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.4',
      '172.16.3.9',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '198.18.0.1',
    ]) {
      expect(isPrivateIpAddress(ip)).toBe(true);
    }
  });

  it('flags loopback, unique-local, link-local, multicast and embedded-private IPv6', () => {
    for (const ip of [
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'febf::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '64:ff9b::a00:1',
      '2002:c0a8:101::1',
      '2002:808:808::1',
      '64:ff9b:1::1',
      'fec0::1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      '100::1',
      '2001:db8::1',
    ]) {
      expect(isPrivateIpAddress(ip)).toBe(true);
    }
  });

  it('lets public addresses through', () => {
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isPrivateIpAddress(ip)).toBe(false);
    }
  });
});

describe('assertHostIsPublic', () => {
  it('cuts a resolver that never answers at its ceiling, as a deadline and not as a private address', async () => {
    const outcome = await assertHostIsPublic(
      'slow.example.org',
      () => new Promise(() => undefined),
      20
    ).catch((err: unknown) => err);
    expect(outcome).not.toBeInstanceOf(PrivateAddressError);
    expect((outcome as { code?: string }).code).toBe('ETIMEOUT');
  });

  it('accepts a host whose every answer is public', async () => {
    await expect(
      assertHostIsPublic('portal.example.org', async () => [{ address: '93.184.216.34' }])
    ).resolves.toBeUndefined();
  });

  it('refuses a host that resolves to a private address, even among public ones (after DNS)', async () => {
    await expect(
      assertHostIsPublic('rebind.example.org', async () => [
        { address: '93.184.216.34' },
        { address: '10.0.0.7' },
      ])
    ).rejects.toBeInstanceOf(PrivateAddressError);
  });

  it('refuses the metadata name, localhost, and literal private addresses without resolving', async () => {
    const resolve = jest.fn(async () => [{ address: '93.184.216.34' }]);
    for (const host of [
      'localhost',
      'a.localhost',
      '127.0.0.1',
      '169.254.169.254',
      '[::1]',
      '10.1.2.3',
    ]) {
      await expect(assertHostIsPublic(host, resolve)).rejects.toBeInstanceOf(PrivateAddressError);
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses a host with no answer at all', async () => {
    await expect(assertHostIsPublic('empty.example.org', async () => [])).rejects.toBeInstanceOf(
      PrivateAddressError
    );
  });
});

describe('ssrfSafeLookup (the connect-time pin)', () => {
  it('blocks a name that resolves to loopback', (done) => {
    ssrfSafeLookup('localhost', {}, (err) => {
      expect((err as NodeJS.ErrnoException | null)?.code).toBe('ESSRFBLOCKED');
      done();
    });
  });
});
