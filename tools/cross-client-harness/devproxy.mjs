/**
 * A PER-DEVICE PROXY THAT HOLDS ONE PHONE'S API ANSWERS WHILE ITS PUSH CHANNEL STAYS UP.
 *
 * ## Why it exists (2026-12-23)
 *
 * The `kept background admission` reading (Android, 1.12.1 -> 1.12.3) needs the API unreachable for
 * ONE device while FCM still wakes it. Airplane mode kills the push too, and the bench phone has no
 * root for `iptables`. `net.mjs` and `fault.mjs` act on a browser page over CDP and cannot see the
 * native background path (a push wake runs with no page at all).
 *
 * ## The design - nothing in the product, nothing on the shared host
 *
 * The device's own system HTTP proxy points at this process:
 *
 *   adb -s <serial> reverse tcp:<port> tcp:<port>
 *   adb -s <serial> shell settings put global http_proxy 127.0.0.1:<port>
 *
 * so the proxy is "per device" by construction: it exists only for the phone that was pointed at it,
 * and no other client, and not the estate, knows it. It is an HTTP `CONNECT` proxy and never opens
 * TLS, so it sees only the host name. Every host that is not held is relayed untouched (that includes
 * Google's push hosts, should the push service ever honour the proxy). A held host is the API origin
 * (`--host`, REQUIRED: the host of the estate under test, `SITE` in `names.mjs`):
 *
 * | mode      | a new CONNECT to a held host                 | an already open tunnel to it |
 * | --------- | -------------------------------------------- | ---------------------------- |
 * | `pass`    | relayed                                      | carried                      |
 * | `hold`    | accepted, NOT answered until `release`       | destroyed when `hold` is set |
 * | `fail`    | answered `502` at once (the app sees an unreachable host) | destroyed when `fail` is set |
 *
 * `hold` is "the answers are held" (the client waits), `fail` is "the host is unreachable" (the
 * client's `Unreachable` branch is taken at once). `release` is `pass` plus delivering every held
 * CONNECT. Destroying open tunnels at the switch is what makes it prompt: a keep-alive socket would
 * otherwise carry the held host's traffic through the window.
 *
 * ## It ALWAYS gives the phone its network back
 *
 * A device left pointed at a dead proxy has no internet at all. `start` clears the setting on exit
 * (SIGINT, SIGTERM, normal), and `bun devproxy.mjs off --serial S` clears it by hand. The proxy
 * setting is read back with `settings get`; a setup that does not read back is an error.
 *
 * ## Operating it
 *
 *   bun devproxy.mjs start --serial <serial> [--port 18080] [--control 18081] --host <estate host> [--mode pass]
 *   bun devproxy.mjs hold|fail|release|pass|status [--control 18081]
 *   bun devproxy.mjs off --serial <serial>
 *
 * The control channel is a loopback HTTP port (`POST /mode/<mode>`, `GET /status`). Every transition
 * and every CONNECT decision is a log line with its host, so a row can join them to the phone's log.
 */
import { createServer, connect } from 'node:net';
import { createServer as createHttp } from 'node:http';
import { spawnSync } from 'node:child_process';
import { assertSerial } from './devfault.mjs';

/** The modes, in the order of the table above. */
export const MODES = ['pass', 'hold', 'fail'];

/**
 * Parses the first line of a proxy request into `{ host, port }` for a `CONNECT`, else null.
 * Only `CONNECT host:port HTTP/1.x` is a tunnel; plain `GET http://` proxying is not offered (the
 * app speaks https only, and an unproxied plain request must fail loudly, not pass silently).
 *
 * @param {string} line
 * @returns {{ host: string, port: number } | null}
 */
export function parseConnect(line) {
  const m = /^CONNECT\s+(\[[0-9a-fA-F:.]+\]|[^\s:]+):(\d{1,5})\s+HTTP\/1\.[01]\s*$/.exec(line.trim());
  if (!m) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { host: m[1].replace(/^\[|\]$/g, '').toLowerCase(), port };
}

/**
 * True when `host` is one of the held hosts: an exact name or a subdomain of one.
 *
 * @param {string} host
 * @param {string[]} held
 */
export function isHeld(host, held) {
  const h = host.toLowerCase();
  return held.some((x) => h === x || h.endsWith(`.${x}`));
}

/**
 * The state machine, with no sockets: what a CONNECT to `host` must do in `mode`.
 *
 * @param {string} mode one of MODES
 * @param {string} host
 * @param {string[]} held
 * @returns {'relay' | 'queue' | 'refuse'}
 */
export function decide(mode, host, held) {
  if (!MODES.includes(mode)) throw new Error(`unknown mode ${mode}`);
  if (mode === 'pass' || !isHeld(host, held)) return 'relay';
  return mode === 'hold' ? 'queue' : 'refuse';
}

/**
 * Starts the proxy. Returns a handle: `setMode`, `status`, `close`.
 *
 * @param {{ port?: number, held?: string[], mode?: string, log?: (s: string) => void,
 *           dial?: (host: string, port: number) => import('node:net').Socket }} opts
 */
export async function startProxy(opts = {}) {
  if (!opts.held?.length) throw new Error('startProxy needs the held host(s): the proxy names no estate itself');
  const held = opts.held.map((h) => h.toLowerCase());
  const log = opts.log ?? ((s) => console.log(`${new Date().toISOString()} ${s}`));
  const dial = opts.dial ?? ((host, port) => connect({ host, port }));
  let mode = opts.mode ?? 'pass';
  if (!MODES.includes(mode)) throw new Error(`unknown mode ${mode}`);
  /** EVERY accepted client socket (held host or not), so `close` can end them all: `server.close` waits for open connections. */
  const sockets = new Set();
  /** Open tunnels to a held host, destroyed when the mode stops passing. */
  const heldTunnels = new Set();
  /** CONNECTs waiting for a release: `{ client, host, port, head }`. */
  let queue = [];
  const counts = { relayed: 0, everQueued: 0, refused: 0, released: 0 };

  function relay(client, host, port, head) {
    const upstream = dial(host, port);
    const isHeldHost = isHeld(host, held);
    let answered = false;
    upstream.once('connect', () => {
      answered = true;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    const end = () => {
      heldTunnels.delete(client);
      client.destroy();
      upstream.destroy();
    };
    upstream.on('error', (e) => {
      log(`[devproxy] upstream ${host}:${port} error ${e.code ?? e.message}`);
      if (!answered && !client.destroyed) client.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      end();
    });
    client.on('error', end);
    client.on('close', end);
    upstream.on('close', end);
    if (isHeldHost) heldTunnels.add(client);
    counts.relayed++;
  }

  function onConnect(client, line, head) {
    const target = parseConnect(line);
    if (!target) {
      log(`[devproxy] refused a request that is not a CONNECT: ${line.slice(0, 60)}`);
      client.end('HTTP/1.1 405 Method Not Allowed\r\n\r\n');
      return;
    }
    const verdict = decide(mode, target.host, held);
    if (verdict === 'relay') {
      if (isHeld(target.host, held)) log(`[devproxy] CONNECT ${target.host}:${target.port} -> relayed (mode=${mode})`);
      relay(client, target.host, target.port, head);
    } else if (verdict === 'queue') {
      counts.everQueued++;
      log(`[devproxy] CONNECT ${target.host}:${target.port} -> HELD (queued=${queue.length + 1})`);
      queue.push({ client, ...target, head });
      client.on('close', () => {
        queue = queue.filter((q) => q.client !== client);
      });
    } else {
      counts.refused++;
      log(`[devproxy] CONNECT ${target.host}:${target.port} -> REFUSED 502 (unreachable)`);
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    }
  }

  const server = createServer((client) => {
    sockets.add(client);
    client.once('close', () => sockets.delete(client));
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) {
        if (buf.length > 16384) client.destroy();
        return;
      }
      client.off('data', onData);
      client.pause();
      const line = buf.subarray(0, buf.indexOf('\r\n')).toString('latin1');
      onConnect(client, line, buf.subarray(end + 4));
      client.resume();
    };
    client.on('data', onData);
    client.on('error', () => {});
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', resolve);
  });

  return {
    port: server.address().port,
    /** Switches the mode; `pass` delivers every held CONNECT, the others cut open held tunnels. */
    setMode(next) {
      if (!MODES.includes(next)) throw new Error(`unknown mode ${next}`);
      const prev = mode;
      mode = next;
      if (next === 'pass') {
        const q = queue;
        queue = [];
        for (const w of q) {
          counts.released++;
          log(`[devproxy] release ${w.host}:${w.port}`);
          relay(w.client, w.host, w.port, w.head);
        }
      } else {
        for (const c of heldTunnels) c.destroy();
        heldTunnels.clear();
        if (next === 'fail') {
          for (const w of queue) w.client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          queue = [];
        }
      }
      log(`[devproxy] mode ${prev} -> ${next}`);
    },
    status: () => ({ mode, held, queued: queue.length, openHeldTunnels: heldTunnels.size, openSockets: sockets.size, ...counts }),
    close: () =>
      new Promise((resolve) => {
        for (const c of sockets) c.destroy();
        server.close(() => resolve());
      }),
  };
}

// --- the device side ------------------------------------------------------------------------------

/** Runs adb for one serial. `MSYS_NO_PATHCONV` is set: Git Bash must not rewrite a remote path. */
function adb(serial, args) {
  assertSerial(serial);
  const r = spawnSync('adb', ['-s', serial, ...args], {
    encoding: 'utf8',
    env: { ...process.env, MSYS_NO_PATHCONV: '1' },
  });
  if (r.status !== 0) throw new Error(`adb ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

/** Points the device at the proxy and READS IT BACK; a setting that does not read back is an error. */
export function pointDevice(serial, port) {
  adb(serial, ['reverse', `tcp:${port}`, `tcp:${port}`]);
  adb(serial, ['shell', 'settings', 'put', 'global', 'http_proxy', `127.0.0.1:${port}`]);
  const got = adb(serial, ['shell', 'settings', 'get', 'global', 'http_proxy']);
  if (got !== `127.0.0.1:${port}`) throw new Error(`device proxy reads back as "${got}"`);
}

/** Gives the device its network back, and reads it back. Safe to call twice. */
export function releaseDevice(serial, port) {
  adb(serial, ['shell', 'settings', 'put', 'global', 'http_proxy', ':0']);
  if (port) {
    try {
      adb(serial, ['reverse', '--remove', `tcp:${port}`]);
    } catch {
      /* already gone with the cable */
    }
  }
  const got = adb(serial, ['shell', 'settings', 'get', 'global', 'http_proxy']);
  if (got !== ':0' && got !== 'null' && got !== '') throw new Error(`device proxy still reads "${got}"`);
}

function arg(argv, name, dflt) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
}

async function control(argv, method, path) {
  const res = await fetch(`http://127.0.0.1:${arg(argv, 'control', '18081')}${path}`, { method });
  console.log(await res.text());
  if (!res.ok) process.exit(1);
}

async function main(argv) {
  const cmd = argv[0];
  if (cmd === 'start') {
    const serial = assertSerial(arg(argv, 'serial'));
    const proxy = await startProxy({
      port: Number(arg(argv, 'port', '18080')),
      held: (arg(argv, 'host') ?? '').split(',').filter(Boolean),
      mode: arg(argv, 'mode', 'pass'),
    });
    const ctl = createHttp((req, res) => {
      try {
        const m = /^\/mode\/(\w+)$/.exec(req.url);
        if (req.method === 'POST' && m) proxy.setMode(m[1] === 'release' ? 'pass' : m[1]);
        res.end(JSON.stringify(proxy.status()) + '\n');
      } catch (e) {
        res.statusCode = 400;
        res.end(`${e.message}\n`);
      }
    });
    ctl.listen(Number(arg(argv, 'control', '18081')), '127.0.0.1');
    pointDevice(serial, proxy.port);
    console.log(`[devproxy] ${serial} -> 127.0.0.1:${proxy.port}, holding ${proxy.status().held}, mode ${proxy.status().mode}`);
    let done = false;
    const stop = async () => {
      if (done) return;
      done = true;
      try {
        releaseDevice(serial, proxy.port);
        console.log('[devproxy] device proxy cleared');
      } catch (e) {
        console.error(`[devproxy] COULD NOT CLEAR THE DEVICE PROXY: ${e.message} (run: devproxy.mjs off --serial ${serial})`);
      }
      await proxy.close();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }
  if (cmd === 'off') {
    releaseDevice(assertSerial(arg(argv, 'serial')), Number(arg(argv, 'port', '18080')));
    console.log('[devproxy] device proxy cleared');
    return;
  }
  if (cmd === 'status') return control(argv, 'GET', '/status');
  if (['hold', 'fail', 'pass', 'release'].includes(cmd)) return control(argv, 'POST', `/mode/${cmd}`);
  console.error('usage: devproxy.mjs start|hold|fail|release|pass|status|off ...');
  process.exit(2);
}

if (import.meta.main) await main(process.argv.slice(2));
