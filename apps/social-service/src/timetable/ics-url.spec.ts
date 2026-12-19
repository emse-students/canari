import { IcsUrlError, maskIcsUrl, normalizeIcsUrl } from './ics-url';

const TOKEN = 'fictional-token-0000';

describe('normalizeIcsUrl', () => {
  it('rewrites webcal:// and webcals:// to https', () => {
    expect(normalizeIcsUrl(`webcal://portal.example.org/ics/${TOKEN}.ics`).toString()).toBe(
      `https://portal.example.org/ics/${TOKEN}.ics`
    );
    expect(normalizeIcsUrl('WEBCALS://portal.example.org/a.ics').protocol).toBe('https:');
  });

  it('refuses plain http, other schemes, credentials, odd ports, empty and over-long links', () => {
    const problem = (raw: string): string | undefined => {
      try {
        normalizeIcsUrl(raw);
        return undefined;
      } catch (e) {
        return e instanceof IcsUrlError ? e.problem : 'other';
      }
    };
    expect(problem('http://portal.example.org/a.ics')).toBe('scheme');
    expect(problem('ftp://portal.example.org/a.ics')).toBe('scheme');
    expect(problem('file:///etc/passwd')).toBe('scheme');
    expect(problem('https://user:pw@portal.example.org/a.ics')).toBe('credentials');
    expect(problem('https://portal.example.org:8443/a.ics')).toBe('port');
    expect(problem('   ')).toBe('empty');
    expect(problem('not a url')).toBe('invalid');
    expect(problem(`https://portal.example.org/${'a'.repeat(3000)}`)).toBe('too_long');
  });

  it('accepts an explicit 443', () => {
    expect(normalizeIcsUrl('https://portal.example.org:443/a.ics').hostname).toBe(
      'portal.example.org'
    );
  });
});

describe('maskIcsUrl', () => {
  it('keeps the host and drops path, query and fragment', () => {
    const masked = maskIcsUrl(`https://portal.example.org/ics/${TOKEN}.ics?t=${TOKEN}#${TOKEN}`);
    expect(masked).toBe('https://portal.example.org/...');
    expect(masked).not.toContain(TOKEN);
  });

  it('masks a webcal link and answers a placeholder for garbage', () => {
    expect(maskIcsUrl(`webcal://portal.example.org/${TOKEN}`)).toBe(
      'https://portal.example.org/...'
    );
    expect(maskIcsUrl('???')).toBe('invalid-link');
  });
});
