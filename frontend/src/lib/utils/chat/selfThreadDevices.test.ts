// @vitest-environment happy-dom
/**
 * THE DEVICE ID A SNAPSHOT CARRIES (`d`) IS THE DEVICE HALF OF THE LEAF IDENTITY IN THE SELF THREAD'S TREE.
 *
 * The compaction of note tombstones counts the devices of the tree and waits for each to have published
 * the tombstone under its own `d`: if the two ids were ever different strings, no tombstone would be
 * proven (or, worse, a wrong one would). The chain is pinned end to end here, so a change on either side
 * (the credential format, the id the session stores, the id the carrier registers) fails a test:
 *
 *   mls-core credential `userId:deviceId`  <-  WebMlsService (WASM init with `this.deviceId`)
 *   BaseMlsService.getDeviceId()           ->  sessionAuth `setMyDeviceId`  ->  carrier `deviceId`  ->  snapshot `d`
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { selfTreeDeviceIds } from './selfThreadTree';

const read = (rel: string) => readFileSync(rel, 'utf8');

describe('the device id of a snapshot and the one of the MLS leaf are one source', () => {
  it('the credential of a leaf is userId:deviceId, minted in one place', () => {
    expect(read('mls-core/src/state.rs')).toContain(
      'BasicCredential::new(format!("{}:{}", user_id, device_id).into_bytes())'
    );
  });

  it("the WASM client is initialised with the service's own device id", () => {
    expect(read('src/lib/services/WebMlsService.ts')).toContain(
      'loadAndInitWasm(this.userId, this.deviceId'
    );
    expect(read('src/lib/mls-client/mlsCryptoWorkerHandler.ts')).toContain(
      'loadAndInitWasm(msg.userId, msg.deviceId'
    );
  });

  it('getDeviceId() answers that same field, and the session stores exactly it as myDeviceId', () => {
    expect(read('src/lib/services/BaseMlsService.ts')).toMatch(
      /getDeviceId\(\): string \{\s*return this\.deviceId;\s*\}/
    );
    expect(read('src/lib/composables/session/sessionAuth.ts')).toContain(
      'ctx.setMyDeviceId(mlsService.getDeviceId())'
    );
  });

  it("the carrier registers the session's myDeviceId, and asks the tree for its devices", () => {
    const host = read('src/lib/components/layout/ChatBackgroundService.svelte');
    expect(host).toContain('const deviceId = globalSession.myDeviceId;');
    expect(host).toMatch(/setPersonalCarrier\(\{\s*deviceId,/);
    expect(host).toContain('treeDevices:');
    expect(host).toContain('selfTreeDeviceIds(');
  });
});

describe('selfTreeDeviceIds', () => {
  const mls = (leaves: string[] | Error, held = ['g-1']) => ({
    getGroupMemberIdentities: vi.fn(async () => {
      if (leaves instanceof Error) throw leaves;
      return leaves;
    }),
    getLocalGroups: () => held,
  });

  it('lists the device half of every leaf, which is the id a snapshot carries as d', async () => {
    const myDeviceId = 'dev-A';
    const leaves = [`me:${myDeviceId}`, 'me:dev-B', 'me:dev-B'];
    expect(await selfTreeDeviceIds(mls(leaves), 'g-1', 'me')).toEqual([myDeviceId, 'dev-B']);
  });

  it('answers null (compacts nothing) for a tree not read, not held, foreign or malformed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await selfTreeDeviceIds(mls(new Error('x')), 'g-1', 'me')).toBeNull();
    expect(await selfTreeDeviceIds(mls(['me:a'], []), 'g-1', 'me')).toBeNull();
    expect(await selfTreeDeviceIds(mls(['me:a', 'other:b']), 'g-1', 'me')).toBeNull();
    expect(await selfTreeDeviceIds(mls(['me:a', 'me:b:c']), 'g-1', 'me')).toBeNull();
    warn.mockRestore();
    err.mockRestore();
  });
});
