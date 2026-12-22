import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHARED_WORKER_MLS_COMPILED } from '$lib/features';

/**
 * THE SHARED WORKER HOLDS THE CHAT SOCKET FOR EVERY TAB, so a suspension noted in a page's store would
 * not close it, and the worker's own refusals would never reach the page. Until the suspension crosses
 * the port as a TYPE (`AccountSuspendedError`) and notes the page's store, the worker model must stay
 * compiled out. Flipping `SHARED_WORKER_MLS_COMPILED` fails here until the host names the error
 * (docs/wiki/services/account-suspension.md, "What it does to the sessions and the devices").
 */
const src = resolve(__dirname, '../..');

describe('the shared worker model and a suspension', () => {
  it('is compiled out, or the host carries AccountSuspendedError across the port', () => {
    if (!SHARED_WORKER_MLS_COMPILED) return;
    const host = readFileSync(join(src, 'workers/mlsHost.sharedworker.ts'), 'utf8');
    const core = readFileSync(join(src, 'mls-client/mlsHost/mlsHostCore.ts'), 'utf8');
    expect(host + core).toContain('AccountSuspendedError');
  });
});
