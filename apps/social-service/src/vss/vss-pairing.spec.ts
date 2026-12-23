import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException, Logger } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { VssEnabledGuard } from './vss-enabled.guard';
import { VssPairingController } from './vss-pairing.controller';
import { VssPairingService } from './vss-pairing.service';
import { PAIRING_MESSAGES_PER_ADDRESS, PAIRING_MESSAGE_MAX_BYTES } from './vss-pairing';

const REPO = join(__dirname, '../../../..');

describe('the pairing mailbox (what needs no database)', () => {
  it('sits behind the deploy lock, then sign-in, then the throttle, in that order', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, VssPairingController);
    expect(guards).toEqual([VssEnabledGuard, NginxAuthGuard, UserResourceThrottlerGuard]);
  });

  it('writes no access line: its routes live under the nginx location that has access_log off', () => {
    const conf = readFileSync(join(REPO, 'infrastructure/local/Dockerfile.frontend'), 'utf8');
    const at = conf.indexOf('location /api/vss/ {');
    expect(at).toBeGreaterThan(0);
    const block = conf.slice(at, conf.indexOf('}\\n', at));
    expect(block).toContain('access_log off;');
    // The controller's prefix is that location's.
    expect(Reflect.getMetadata('path', VssPairingController)).toBe('vss/pairing');
  });

  it('matches the CHECKs of migration 244 in its bounds', () => {
    const sql = readFileSync(join(__dirname, '../migrations/244_vss_pairing_mailbox.sql'), 'utf8');
    expect(sql).toContain(`BETWEEN 1 AND ${PAIRING_MESSAGE_MAX_BYTES}`);
    expect(sql).toContain(`"seq" < ${PAIRING_MESSAGES_PER_ADDRESS}`);
  });

  it('refuses a message of the wrong size before it touches the database', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const db = { transaction: jest.fn(), query: jest.fn() };
    const service = new VssPairingService(db as never);
    const address = Buffer.alloc(32, 1);
    for (const size of [0, PAIRING_MESSAGE_MAX_BYTES + 1]) {
      const error = await service.post('a', address, Buffer.alloc(size)).catch((e) => e);
      expect(error).toBeInstanceOf(HttpException);
      expect(error.getResponse()).toEqual({ code: 'message-size' });
    }
    expect(db.transaction).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('[VSS] pairing post refused: message-size');
    warn.mockRestore();
  });
});
