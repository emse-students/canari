/** Serves the shared-worker probe and prints what each page reports (README.md). */
const dir = import.meta.dir;
Bun.serve({
  port: 8787,
  hostname: '127.0.0.1',
  async fetch(req, srv) {
    const u = new URL(req.url);
    if (u.pathname === '/ws')
      return srv.upgrade(req, {
        data: String(req.headers.get('cookie')).includes('rt=1')
          ? 'ws-cookie-sent'
          : 'ws-cookie-missing',
      })
        ? undefined
        : new Response('no', { status: 400 });
    if (u.pathname === '/report') {
      console.log('REPORT ' + (await req.text()));
      return new Response('ok');
    }
    if (u.pathname === '/cookie-echo')
      return new Response(
        String(req.headers.get('cookie')).includes('rt=1') ? 'cookie-sent' : 'cookie-missing'
      );
    const f = Bun.file(dir + (u.pathname === '/' ? '/index.html' : u.pathname));
    if (!(await f.exists())) return new Response('not found', { status: 404 });
    const type = u.pathname.endsWith('.js') ? 'text/javascript' : 'text/html';
    const h = { 'content-type': type };
    if (u.pathname === '/') h['set-cookie'] = 'rt=1; HttpOnly; SameSite=Strict; Path=/';
    return new Response(f, { headers: h });
  },
  websocket: {
    message(ws, m) {
      ws.send('echo:' + m + ':' + ws.data);
    },
  },
});
console.log('listening');
