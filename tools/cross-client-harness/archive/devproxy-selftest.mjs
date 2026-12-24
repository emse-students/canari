/**
 * THE PER-DEVICE PROXY HOLDS, REFUSES AND RELEASES WHAT IT SHOULD - against a local upstream, no phone.
 *
 * `devproxy.mjs` decides per CONNECT; a wrong decision either leaks the held host's traffic through a
 * "held" window (the reading then proves nothing) or stalls a host that must flow (the push path).
 * This gate drives the pure decisions and then the real server with a stub dialer.
 *
 *   bun archive/devproxy-selftest.mjs
 */
import { createServer, connect } from 'node:net';
import { decide, isHeld, parseConnect, startProxy } from '../devproxy.mjs';

let failures = 0;
const ok = (label, cond) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}   ${label}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HELD = ['api.example.test'];

ok('a CONNECT line parses', JSON.stringify(parseConnect('CONNECT Api.Example.TEST:443 HTTP/1.1')) === '{"host":"api.example.test","port":443}');
ok('a GET is not a tunnel', parseConnect('GET http://x/ HTTP/1.1') === null);
ok('port 0 is refused', parseConnect('CONNECT x:0 HTTP/1.1') === null);
ok('the held host and its subdomains are held', isHeld('api.example.test', HELD) && isHeld('a.api.example.test', HELD));
ok('a look-alike suffix is NOT held', !isHeld('xapi.example.test', HELD) && !isHeld('example.test', HELD));
ok('pass relays the held host', decide('pass', 'api.example.test', HELD) === 'relay');
ok('hold queues the held host', decide('hold', 'api.example.test', HELD) === 'queue');
ok('fail refuses the held host', decide('fail', 'api.example.test', HELD) === 'refuse');
ok('hold relays a host that is not held (the push path)', decide('hold', 'mtalk.google.com', HELD) === 'relay');
ok('fail relays a host that is not held', decide('fail', 'mtalk.google.com', HELD) === 'relay');
try {
  decide('drop', 'x', HELD);
  ok('an unknown mode is refused', false);
} catch {
  ok('an unknown mode is refused', true);
}

// the live half: an echo upstream standing in for every host
const upstream = createServer((s) => s.on('data', (d) => s.write(`echo:${d}`)));
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upPort = upstream.address().port;
const proxy = await startProxy({ held: HELD, mode: 'hold', log: () => {}, dial: () => connect({ host: '127.0.0.1', port: upPort }) });

/** Opens a CONNECT through the proxy; resolves with the status line and the socket. */
function tunnel(host) {
  return new Promise((resolve) => {
    const s = connect({ host: '127.0.0.1', port: proxy.port }, () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
    let buf = '';
    const onData = (d) => {
      buf += d;
      if (buf.includes('\r\n\r\n')) {
        s.off('data', onData);
        resolve({ status: buf.split('\r\n')[0], socket: s });
      }
    };
    s.on('data', onData);
    s.on('error', () => resolve({ status: 'error', socket: s }));
    s.on('close', () => resolve({ status: 'closed', socket: s }));
  });
}
const settled = (p) => Promise.race([p.then(() => true), sleep(300).then(() => false)]);

const push = tunnel('mtalk.google.com');
ok('hold: a host that is not held answers at once', (await push).status.includes('200'));
const api = tunnel('api.example.test');
ok('hold: the held host is NOT answered', !(await settled(api)) && proxy.status().queued === 1);
proxy.setMode('pass');
const released = await api;
ok('release: the held CONNECT is delivered', released.status.includes('200') && proxy.status().queued === 0);
released.socket.write('ping');
const echoed = await new Promise((r) => released.socket.once('data', (d) => r(String(d))));
ok('release: the tunnel carries bytes', echoed === 'echo:ping');

let closed = false;
released.socket.on('close', () => (closed = true));
proxy.setMode('fail');
await sleep(100);
ok('fail: an open held tunnel is destroyed', closed);
const refused = await tunnel('api.example.test');
ok('fail: a new CONNECT to the held host gets 502 at once', refused.status.includes('502'));
ok('fail: a host that is not held still flows', (await tunnel('mtalk.google.com')).status.includes('200'));

proxy.setMode('hold');
const w1 = tunnel('api.example.test');
const w2 = tunnel('api.example.test');
await sleep(150);
ok('hold: five-or-more style herd is queued, none answered', proxy.status().queued === 2);
proxy.setMode('fail');
ok('fail: queued CONNECTs are answered 502, not left hanging', (await w1).status.includes('502') && (await w2).status.includes('502') && proxy.status().queued === 0);

// THE SUITE MUST END ON ITS OWN: no process.exit below. `close` ends every socket the proxy accepted
// (a tunnel to a host that is not held included), so a handle left open keeps this process alive and
// CI hangs - the 2026-12-23 hang was exactly `server.close` waiting on the push tunnel.
(await push).socket.destroy();
await proxy.close();
await new Promise((r) => setImmediate(r));
ok('close ended every accepted socket', proxy.status().openSockets === 0);
await new Promise((r) => upstream.close(r));
console.log(failures ? `\n${failures} FAILED` : '\nall ok');
process.exitCode = failures ? 1 : 0;
