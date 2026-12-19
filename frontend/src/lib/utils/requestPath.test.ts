import { describe, expect, it } from 'vitest';
import { isQuietRequestPath, loggedRequestPath } from './requestPath';

describe('the path a log line may name', () => {
  it('names no id on the reporting scheme routes, nor a signer on the key lookup', () => {
    const dossier = 'ab'.repeat(32);
    expect(loggedRequestPath(`https://x.test/api/vss/dossiers/${dossier}/names/user-42?a=1`)).toBe(
      '/api/vss/dossiers/:id/names/:id'
    );
    expect(loggedRequestPath(`/api/vss/dossiers/${dossier}/blobs/0a0b/3`)).toBe(
      '/api/vss/dossiers/:id/blobs/:id/:id'
    );
    expect(loggedRequestPath('/api/mls/devices/user-42/phone-1/signature-keys')).toBe(
      '/api/mls/devices/:user/:device/signature-keys'
    );
    expect(loggedRequestPath('/api/mls/devices/us%2Fer/phone/signature-keys')).toBe(
      '/api/mls/devices/:user/:device/signature-keys'
    );
  });

  it('leaves every other path as it was, without origin or query', () => {
    expect(loggedRequestPath('https://x.test/api/users/user-42?full=1')).toBe('/api/users/user-42');
  });

  it('keeps both below the log ring: debug only', () => {
    expect(isQuietRequestPath(loggedRequestPath('/api/vss/dossiers/ab/names/u'))).toBe(true);
    expect(isQuietRequestPath(loggedRequestPath('/api/mls/devices/u/d/signature-keys'))).toBe(true);
    expect(isQuietRequestPath('/api/users/u')).toBe(false);
  });
});
