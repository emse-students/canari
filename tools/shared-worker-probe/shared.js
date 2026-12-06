// Spike: what a SharedWorker can do in this engine.
const results = {};
async function probe() {
  results.scope =
    typeof SharedWorkerGlobalScope !== 'undefined' && self instanceof SharedWorkerGlobalScope;
  results.workerCtor = typeof Worker;
  if (typeof Worker === 'function') {
    try {
      const w = new Worker('nested.js');
      results.nestedWorker = await new Promise((res) => {
        w.onmessage = (e) => res(String(e.data));
        w.onerror = (e) => res('error:' + (e.message || 'unknown'));
        w.postMessage('ping');
        setTimeout(() => res('no-answer'), 3000);
      });
      w.terminate();
    } catch (e) {
      results.nestedWorker = 'throw:' + e;
    }
  }
  try {
    results.idb = await new Promise((res) => {
      const r = indexedDB.open('spike-sw', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('s');
      r.onerror = () => res('error:' + r.error);
      r.onsuccess = () => {
        const tx = r.result.transaction('s', 'readwrite');
        tx.objectStore('s').put('v', 'k');
        tx.oncomplete = () => {
          const g = r.result.transaction('s').objectStore('s').get('k');
          g.onsuccess = () => res('ok:' + g.result);
        };
        tx.onerror = () => res('txerror:' + tx.error);
      };
    });
  } catch (e) {
    results.idb = 'throw:' + e;
  }
  try {
    results.locks = typeof navigator.locks;
    if (navigator.locks) {
      results.lockGrant = await navigator.locks.request('spike-lock', { ifAvailable: true }, (l) =>
        l ? 'granted' : 'unavailable'
      );
      const q = await navigator.locks.query();
      results.lockQuery = 'ok:' + (q.held || []).length;
    }
  } catch (e) {
    results.locks = 'throw:' + e;
  }
  try {
    const m = await WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    results.wasm = m.instance ? 'ok' : 'no-instance';
  } catch (e) {
    results.wasm = 'throw:' + e;
  }
  try {
    results.ws = await new Promise((res) => {
      const ws = new WebSocket(location.origin.replace('http', 'ws') + '/ws');
      ws.onopen = () => ws.send('hello');
      ws.onmessage = (e) => {
        res('ok:' + e.data);
        ws.close();
      };
      ws.onerror = () => res('error');
      setTimeout(() => res('timeout'), 3000);
    });
  } catch (e) {
    results.ws = 'throw:' + e;
  }
  try {
    const r = await fetch('/cookie-echo', { credentials: 'include' });
    results.cookieFromWorker = await r.text();
  } catch (e) {
    results.cookieFromWorker = 'throw:' + e;
  }
  try {
    const d = await navigator.storage.getDirectory();
    results.opfs = d ? 'ok' : 'none';
  } catch (e) {
    results.opfs = 'throw:' + e;
  }
  results.broadcastChannel = typeof BroadcastChannel;
  return results;
}
const done = probe();
let leaderLock = 'not-asked';
const ver = new URL(location.href).searchParams.get('v') || 'none';
onconnect = (e) => {
  const port = e.ports[0];
  port.onmessage = async (m) => {
    if (m.data === 'probe') port.postMessage({ kind: 'probe', ver, results: await done });
    if (m.data === 'lead') {
      // Hold the lock for the worker's whole life when granted, as the design says.
      navigator.locks.request('spike-leader', { ifAvailable: true }, (l) => {
        leaderLock = l ? 'granted' : 'unavailable';
        port.postMessage({ kind: 'lead', ver, leaderLock });
        return l ? new Promise(() => {}) : undefined;
      });
    }
  };
  port.start();
};
