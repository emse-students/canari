import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LIVE = '11111111-1111-4111-8111-111111111111';
const SWARM = join(import.meta.dir, 'swarm.mjs');

/** A fake estate: the key read, and a manifest that tells 500 ms and echoes the chat cursors it got. */
let server;
let dir;
const seen = { keyReads: 0, manifests: [], bearers: new Set() };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'live-swarm-test-'));
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      seen.bearers.add(req.headers.get('authorization'));
      if (url.pathname === `/api/lives/${LIVE}`) {
        seen.keyReads++;
        return Response.json({ id: LIVE });
      }
      if (url.pathname === `/api/lives/${LIVE}/manifest`) {
        seen.manifests.push(url.search);
        return Response.json({
          viewers: 3,
          pollAfterMs: 500,
          chat: { messagesCursor: 7, reactionsCursor: 2, arrivalsCursor: 1 },
        });
      }
      return new Response('{}', { status: 404 });
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

/** Runs the swarm as a subprocess, as a person would; resolves to its exit code and stdout. */
async function run(args, env = {}) {
  const proc = Bun.spawn([process.execPath, SWARM, ...args], {
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { code, out };
}

describe('swarm.mjs', () => {
  it('refuses a production host before any request is made', async () => {
    const tokens = join(dir, 'tokens.txt');
    writeFileSync(tokens, 'tok-1\n');
    const { code } = await run(['--base', 'https://example.org', '--live', LIVE], {
      LIVE_SWARM_TOKENS_FILE: tokens,
    });
    expect(code).toBe(1);
  });

  it('reads the key once per viewer, follows the told interval and the chat cursors, and reports', async () => {
    const tokens = join(dir, 'tokens-run.txt');
    writeFileSync(tokens, 'tok-1\ntok-2\n');
    const out = join(dir, 'run.json');
    const { code, out: stdout } = await run(
      [
        '--base',
        `http://127.0.0.1:${server.port}`,
        '--live',
        LIVE,
        '--viewers',
        '4',
        '--seconds',
        '3',
        '--ramp',
        '1',
        '--out',
        out,
      ],
      { LIVE_SWARM_TOKENS_FILE: tokens }
    );
    expect(code).toBe(0);
    const report = JSON.parse(stdout.trim());
    expect(report).toEqual(JSON.parse(readFileSync(out, 'utf8')));
    expect(report.viewers).toBe(4);
    expect(report.accounts).toBe(2);
    expect(report.keyReads).toBe(4);
    expect(seen.keyReads).toBe(4);
    expect(report.pollAfterMsTold).toEqual([500]);
    expect(report.maxViewersSeen).toBe(3);
    expect(report.statuses[200]).toBe(report.polls);
    expect(report.notes[0]).toContain('share 2 account(s)');
    // The first poll has no cursors, later ones carry what the server answered, as the player does.
    expect(seen.manifests[0]).toBe('?chat=1');
    expect(
      seen.manifests.some((q) => q.includes('messagesAfter=7') && q.includes('reactionsAfter=2'))
    ).toBe(true);
    // Tokens travel as bearers only, and both accounts were used.
    expect([...seen.bearers].sort()).toEqual(['Bearer tok-1', 'Bearer tok-2']);
  }, 20_000);
});
