#!/usr/bin/env bun
/**
 * A local HTTPS proxy that lets a browser change its source address in the middle of a CAS sign-in,
 * for `browser-run.mjs --variant ip`. Chrome is started with `--proxy-server=http://127.0.0.1:<port>`;
 * every CONNECT goes out directly until the control port flips the route to a SOCKS5 tunnel (an
 * `ssh -N -D` to another network), at which point the proxy closes the tunnels already open to the
 * CAS host so the browser's next request opens a new one through the new route.
 *
 * Control (on its own port, never through the proxy):
 *   GET /route/direct | /route/remote  - switch, closing the CAS host's open tunnels
 *   GET /stats                         - every CONNECT so far: host, route, time
 * Usage: tools/cas-pin-probe/README.md.
 */
import net from "node:net";
import { parseArgs } from "node:util";

const log = (...a) => console.error("[egress-proxy]", ...a);

const { values: opt } = parseArgs({
  options: {
    port: { type: "string", default: "8899" },
    control: { type: "string", default: "8898" },
    socks: { type: "string", default: "1080" },
    "cas-host": { type: "string", default: "cas.emse.fr" },
  },
});

let route = "direct";
/** Every tunnel opened, in order, with the route it took: the proof a switch really happened. */
const connects = [];
/** Open client sockets per host, so a switch can close the CAS host's. */
const open = new Map();

/** Opens a TCP connection to host:port through the SOCKS5 tunnel (no authentication). */
function viaSocks(host, port) {
  return new Promise((resolve, reject) => {
    const s = net.connect(Number(opt.socks), "127.0.0.1");
    let stage = 0;
    s.once("error", reject);
    s.on("connect", () => s.write(Buffer.from([5, 1, 0])));
    s.on("data", function onData(buf) {
      if (stage === 0) {
        if (buf[0] !== 5 || buf[1] !== 0) return reject(new Error("socks: no-auth refused"));
        stage = 1;
        const name = Buffer.from(host);
        s.write(
          Buffer.concat([
            Buffer.from([5, 1, 0, 3, name.length]),
            name,
            Buffer.from([port >> 8, port & 255]),
          ]),
        );
        return;
      }
      s.removeListener("data", onData);
      if (buf[1] !== 0) return reject(new Error(`socks: connect refused (${buf[1]})`));
      resolve(s);
    });
  });
}

const proxy = net.createServer((client) => {
  client.once("data", async (head) => {
    const line = head.toString("latin1").split("\r\n")[0];
    const m = /^CONNECT ([^:\s]+):(\d+) HTTP/.exec(line);
    if (!m) {
      log(`refused non-CONNECT request: ${line.slice(0, 60)}`);
      return client.end("HTTP/1.1 405 Method Not Allowed\r\n\r\n");
    }
    const [, host, port] = m;
    const taken = route;
    try {
      const upstream =
        taken === "remote" ? await viaSocks(host, Number(port)) : net.connect(Number(port), host);
      if (taken === "direct")
        await new Promise((res, rej) => upstream.once("connect", res).once("error", rej));
      connects.push({ at: new Date().toISOString(), host, route: taken });
      if (!open.has(host)) open.set(host, new Set());
      open.get(host).add(client);
      client.on("close", () => open.get(host)?.delete(client));
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      client.pipe(upstream).pipe(client);
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
    } catch (e) {
      log(`CONNECT ${host} via ${taken} failed: ${e.message}`);
      client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    }
  });
});
proxy.listen(Number(opt.port), "127.0.0.1", () => log(`proxy on ${opt.port}, route ${route}`));

Bun.serve({
  port: Number(opt.control),
  hostname: "127.0.0.1",
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/stats") return Response.json({ route, connects });
    const want = /^\/route\/(direct|remote)$/.exec(path)?.[1];
    if (!want) return new Response("not found", { status: 404 });
    route = want;
    const closing = open.get(opt["cas-host"]) ?? new Set();
    for (const s of closing) s.destroy();
    log(`route -> ${route}; closed ${closing.size} open tunnel(s) to ${opt["cas-host"]}`);
    return Response.json({ route, closed: closing.size });
  },
});
