let release;
navigator.locks.request(
  'spike-alive',
  () =>
    new Promise((r) => {
      release = r;
    })
);
onconnect = (e) => {
  const port = e.ports[0];
  port.onmessage = (m) => {
    if (m.data === 'held')
      navigator.locks
        .query()
        .then((q) => port.postMessage('held:' + q.held.map((l) => l.name).join(',')));
    if (m.data === 'die') {
      port.postMessage('closing');
      setTimeout(() => self.close(), 50);
    }
  };
  port.start();
};
