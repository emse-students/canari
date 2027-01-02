/*
 * THE PAGE SIDE OF THE FOURTEEN ANDROID BRIDGES (canariTheme, canariGestures, canariBack, canariAudio, canariOrientation, canariCall, canariIme, canariPrivacyScreen, canariCamera, canariDeviceLock, canariDeepLink, canariProcessExit, canariWakes, canariUpload) (docs/wiki/frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25).
 *
 * `MainActivity` injects this file at document start for the app's own origin ONLY
 * (`WebViewCompat.addDocumentStartJavaScript` with the same origin rules as the listener), then
 * calls `canariBridgesInstall(window, names)`. Each bridge keeps the API its callers use
 * (`window.canariTheme.set(theme)`, ...); every method posts ONE JSON message
 * `{b: bridge, m: method, a: [args]}` to the web message listener `window.canariBridge`, which
 * Android delivers only from the app's own origin in the top frame.
 *
 * THREE THINGS ARE NOT A PLAIN CALL, because a web message is one-way:
 * - `canariAudio.ringerMode()` returns the value the shell PUSHED (`window.__canariRinger`, set by
 *   `MainActivity` at the page's `hello` and at every ringer change). Before the first push it is
 *   RINGER_UNTOLD (-2): an app tone asked then WAITS for the `canari:ringer` event that follows each push.
 * - `canariAudio.pullMediaVolume()` asks the shell to dispatch the `canari-device-volume` event
 *   (the pull iOS already uses); it replaces the synchronous `mediaVolume()`.
 * - `canariCall.isDndRegrantOwed()`, `canariDeviceLock.unlockedAndActive()` and `canariDeepLink.claim(url)` return a Promise<boolean>,
 *   `canariUpload.part(...)` a Promise<boolean> (the part is on disk), `canariWakes.begin()` a Promise<number> (the session, -1 for none), `canariWakes.proven(begun)` a Promise<boolean>, and `canariProcessExit.take()` a Promise<string>, answered by the shell through
 *   `window.__canariBridgeAnswer(id, nonce, value)`; a request still pending when the document hides is REJECTED with an error whose `pageHidden` is true, never left hanging.
 *
 * A missing port is a defect, said once at error level, and the call is dropped: there is no
 * fallback to another transport.
 */
var RINGER_UNTOLD = -2;

var CANARI_BRIDGE_SPEC = {
  canariTheme: { fire: ['set', 'setStatusBarHidden', 'setGround'] },
  canariGestures: { fire: ['setRightBand', 'clearRightBand', 'setLeftBand', 'clearLeftBand'] },
  canariBack: { fire: ['setOverlayDepth'] },
  canariAudio: { fire: ['pullMediaVolume'] },
  canariOrientation: { fire: ['set'] },
  canariIme: { fire: ['pageReady'] },
  canariPrivacyScreen: { fire: ['set'] },
  canariCamera: { fire: ['set'] },
  canariDeviceLock: { ask: ['unlockedAndActive'] },
  canariDeepLink: { fire: ['acknowledge'], ask: ['claim'] },
  canariProcessExit: { fire: ['acknowledge'], ask: ['take'] },
  canariWakes: { ask: ['begin', 'proven'] },
  canariUpload: { fire: ['cancel', 'cancelAll'], ask: ['part'] },
  canariCall: {
    fire: [
      'start',
      'update',
      'stop',
      'askFocus',
      'ringStart',
      'ringStop',
      'dndRegrantAnswered',
      'openCallChannelSettings',
      'pageLoaded',
    ],
    ask: ['isDndRegrantOwed'],
  },
};

// It is called by the script `MainActivity` appends (`pageBridgeScript`), not from this file.
// oxlint-disable-next-line no-unused-vars
function canariBridgesInstall(win, names) {
  // THE TOP FRAME ONLY: document-start scripts match an origin, not a frame, so a same-origin iframe
  // also receives this file. It gets no bridge and posts nothing (the shell would drop it and log).
  if (win.top !== undefined && win.top !== win) return;
  var portSaid = false;
  var nextId = 1;
  // Drawn once per DOCUMENT: ids restart at 1 in a reloaded page, so an answer addressed to the previous
  // document must not settle this one's request. Sent with every ask, echoed by the shell.
  var nonce = Math.floor(Math.random() * 2147483646) + 1;
  var pending = {};
  var rejecters = {};

  function port() {
    var p = win.canariBridge;
    if (p && typeof p.postMessage === 'function') return p;
    if (!portSaid) {
      portSaid = true;
      console.error(
        '[BRIDGE] window.canariBridge is absent - this WebView has no web message listener for this origin; the native bridges do nothing'
      );
    }
    return null;
  }

  function send(bridge, method, args, id) {
    var p = port();
    if (!p) return false;
    var message = { b: bridge, m: method, a: args };
    if (id !== undefined) {
      message.i = id;
      message.n = nonce;
    }
    try {
      p.postMessage(JSON.stringify(message));
      return true;
    } catch (e) {
      console.error('[BRIDGE] posting ' + bridge + '.' + method + ' failed', e);
      return false;
    }
  }

  // A document going away settles every ask it still has pending (a rejection, never a hang): the shell
  // answers every request it receives, but an answer for a document that is gone is dropped, and a caller
  // must not wait on it forever (`reportPreviousSessionEnd`).
  if (typeof win.addEventListener === 'function') {
    var bfcacheSaid = false;
    win.addEventListener('pagehide', function (event) {
      var ids = Object.keys(pending);
      if (event && event.persisted && !bfcacheSaid) {
        bfcacheSaid = true;
        console.info(
          '[BRIDGE] the page was hidden into the back/forward cache with ' + ids.length + ' request(s) pending: they are rejected as page-hidden'
        );
      }
      for (var k = 0; k < ids.length; k++) {
        var reject = rejecters[ids[k]];
        delete pending[ids[k]];
        delete rejecters[ids[k]];
        if (reject) {
          // A distinct TYPE (`pageHidden`), classified by callers as a field, never by its message: a
          // request cut short by the page going away is not a failed request.
          var gone = new Error('the page is going away before the shell answered');
          gone.name = 'PageHiddenError';
          gone.pageHidden = true;
          reject(gone);
        }
      }
    });
  }

  win.__canariBridgeAnswer = function (id, answerNonce, value) {
    if (answerNonce !== nonce) {
      console.warn('[BRIDGE] an answer for another document was ignored');
      return;
    }
    var resolve = pending[id];
    if (!resolve) {
      console.warn('[BRIDGE] an answer arrived for no pending request ' + id);
      return;
    }
    delete pending[id];
    delete rejecters[id];
    resolve(value);
  };

  function makeBridge(name, spec) {
    var bridge = {};
    (spec.fire || []).forEach(function (method) {
      bridge[method] = function () {
        send(name, method, Array.prototype.slice.call(arguments));
      };
    });
    (spec.ask || []).forEach(function (method) {
      bridge[method] = function () {
        var args = Array.prototype.slice.call(arguments);
        return new Promise(function (resolve, reject) {
          var id = nextId++;
          pending[id] = resolve;
          rejecters[id] = reject;
          if (!send(name, method, args, id)) {
            delete pending[id];
            delete rejecters[id];
            reject(new Error('the bridge port is absent'));
          }
        });
      };
    });
    if (name === 'canariAudio') {
      bridge.ringerMode = function () {
        return win.__canariRinger;
      };
    }
    return bridge;
  }

  if (win.__canariRinger === undefined) win.__canariRinger = RINGER_UNTOLD;

  for (var i = 0; i < names.length; i++) {
    var spec = CANARI_BRIDGE_SPEC[names[i]];
    if (!spec) {
      console.error('[BRIDGE] no bridge named ' + names[i] + ' in this build of the shim');
      continue;
    }
    win[names[i]] = makeBridge(names[i], spec);
  }

  // The page's `hello`: the shell answers with the ringer mode it holds (`window.__canariRinger`).
  if (names.indexOf('canariAudio') >= 0) send('canariAudio', 'hello', []);
}
