/**
 * The click-and-prove loop of `openConversation`, with the page behind it injected so a self-test
 * (`archive/open-aim-selftest.mjs`) can drive every outcome.
 *
 * THE RETRY IS A SIGNAL FOR A RIG FAULT, NEVER A PATH AROUND A PRODUCT ONE (HEAL-REVOKE-5,
 * 2026-12-25). A second aim is taken ONLY after the first was a MISS (the point belonged to another
 * element) or the row was RE-RENDERED under the pointer: both are the rig aiming at a moving list.
 * A click that LANDED on the tile with nothing re-rendered and no conversation opening is the
 * finding itself - a second aim that happened to open it would hide exactly the defect being read -
 * so it FAILS, carrying both observations. Every aim is said on stderr and carried in the result.
 */

/**
 * Whether the pane header `header` names the conversation titled `title`. An empty header is
 * NOT YET OPEN, so it never matches: the wait re-reads until a name appears. An empty title never matches either (`indexOf('')` would match everything). SELF-CONTAINED: it is also serialised
 * into the page (`.toString()`), so it may reference nothing outside itself.
 */
export function headerNamesTitle(header, title) {
  var norm = function (s) {
    return String(s || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  };
  var h = norm(header);
  var t = norm(title).slice(0, 30);
  if (h === '' || t === '') return false;
  return h.indexOf(t) !== -1;
}

/**
 * Clicks a tile until the REQUESTED conversation is open, or says why not.
 *
 * `click()` resolves to what `realClick` returns and rejects with its errors; `opened()` resolves
 * true once the requested conversation (right header, not just some pane) is open within its
 * deadline; `readState()` and `readHeader()` read the pane afterwards; `log` is stderr.
 * Resolves `{ aims, header }`; throws with every aim's observation in the message.
 */
export async function aimUntilOpen({
  click,
  opened,
  readState,
  readHeader,
  title,
  name,
  port,
  log,
}) {
  const aims = [];
  const said = () => aims.join('; ');
  let lastWasMiss = false;
  for (let aim = 1; aim <= 2; aim += 1) {
    let landed = null;
    try {
      landed = await click();
    } catch (e) {
      const message = String((e && e.message) || e);
      if (!message.startsWith('click missed its target')) {
        // Another failure (no stable element on a phone whose first aim opened ANOTHER tile): the
        // reader needs the earlier aim to read it.
        if (aims.length > 0) throw new Error(`${message} [earlier: ${said()}]`);
        throw e;
      }
      lastWasMiss = true;
      aims.push(`aim ${aim}: ${message.split('\n')[0].slice(0, 200)}`);
      log(`[rig] openConversation: ${aims[aims.length - 1]}${aim < 2 ? ' - aiming again' : ''}`);
      continue;
    }
    lastWasMiss = false;
    const seen = landed && landed.received ? landed.received : null;
    const rerendered = Boolean(seen && seen.rerendered);
    aims.push(
      `aim ${aim}: landed on the tile=${seen ? seen.expected : 'unseen'}` +
        (rerendered ? ', the row was re-rendered under the pointer' : '')
    );
    if (await opened()) break;
    if (landed && landed.modality === 'mouse' && !seen) {
      // A MOUSE CLICK THE PAGE-SIDE RECORDER NEVER SAW is not a click that "landed": the pointer
      // went down and up on different nodes (a keyed row replaced between the two, which no
      // `click` event survives) or the page swallowed it before any listener. Nothing reached the
      // application, so it has nothing to explain: aim again, and keep what was seen.
      lastWasMiss = true;
      aims[aims.length - 1] = `aim ${aim}: the mouse click was never observed by the page`;
      log(`[rig] openConversation: ${aims[aims.length - 1]}${aim < 2 ? ' - aiming again' : ''}`);
      continue;
    }
    if (!rerendered) {
      // LANDED, NOTHING RE-RENDERED, NOTHING OPENED: the application's to explain. No second aim.
      log(
        `[rig] openConversation: ${aims[aims.length - 1]}, requested conversation not open - NOT retried`
      );
      break;
    }
    log(`[rig] openConversation: ${aims[aims.length - 1]}, not open - aiming again`);
  }
  if (lastWasMiss) {
    throw new Error(
      `openConversation: the last aim at ${JSON.stringify(name)} on port ${port} missed its tile and ` +
        `the requested conversation never opened. ${said()}`
    );
  }
  const state = await readState();
  const header = await readHeader().catch(() => '(unreadable)');
  if (state !== 'composer') {
    throw new Error(
      `openConversation: no composer for ${JSON.stringify(name)} on port ${port} - ` +
        (state === 'removed'
          ? 'the pane IS showing a conversation, and it is one the peer DELETED - which draws a notice ' +
            'and "Supprimer localement" where the composer would be. That is the product working: a ' +
            'check that needs to type here has been handed a dead conversation.'
          : 'nothing is open at all - the click was received and not handled.') +
        ` header=${JSON.stringify(header)} clickedRow=${JSON.stringify(title)} ${said()}`
    );
  }
  if (!headerNamesTitle(header, title)) {
    throw new Error(
      `openConversation: ${header === '' ? 'a pane is open on port ' + port + ' whose header names nothing, so' : 'a conversation is open on port ' + port + ', but'} it is NOT ${JSON.stringify(name)} - ` +
        `header=${JSON.stringify(header)} clickedRow=${JSON.stringify(title)} ${said()}`
    );
  }
  return { aims, header };
}
