// @vitest-environment happy-dom
/**
 * THE APP LEAVES THE SCREEN, THE PATH DIES UNDER ITS IDLE CONNECTION, A NOTICE IS TAPPED
 * (1.8.4-alpha.7 on the bench Mi 9T, 2026-11-30, read twice): the native watcher posted a new mail
 * while the app was at Home, a tap opened the thread, and the call went out on the connection the
 * page held before it left - the server had reset it (`os error 104`; the first reading was a silent
 * path, `os error 110` after ~2 min). The thread showed "the mail server does not answer".
 *
 * The connection a page held when it left the screen is never handed a new call: the tap opens the
 * thread on a fresh connection, and nothing is shown but the mail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeZimbra, zimbraBody } from '../../test/mailFakes';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailNotify', () => ({ forgetMailNoticeTaps: vi.fn(async () => {}) }));

import { APP_FOREGROUND_EVENT } from '$lib/utils/appForeground';
import { MailClient } from './mailClient.svelte';
import { rememberMailPassword } from './sealedMailPassword';
import { ZimbraSoapClient } from './soapClient';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const ADDRESS = 'ada.lovelace@etu.emse.fr';

function mailbox() {
  return new FakeZimbra((r) => {
    switch (r.soap!.name) {
      case 'AuthRequest':
        return zimbraBody({ AuthResponse: { authToken: [{ _content: 't-1' }] } });
      case 'GetInfoRequest':
        return zimbraBody({ GetInfoResponse: { name: ADDRESS, attrs: { _attrs: {} } } });
      case 'GetConvRequest':
        return zimbraBody({ GetConvResponse: { c: [{ id: '-40', su: 'Hi', m: [] }] } });
      default:
        return zimbraBody({});
    }
  });
}

/** What the Android shell says when the app goes to the background or comes back. */
function foreground(on: boolean): void {
  (window as unknown as Record<string, unknown>).__canariForeground = on;
  window.dispatchEvent(new CustomEvent(APP_FOREGROUND_EVENT, { detail: { foreground: on } }));
}

beforeEach(() => localStorage.clear());
afterEach(() => foreground(true));

describe('a notice tapped after a stay in the background', () => {
  it('opens the thread on a NEW connection: the one held before leaving is never reused', async () => {
    await rememberMailPassword('user-bg', KEY, { account: ADDRESS, password: 'pw' });
    const zimbra = mailbox();
    const soap = new ZimbraSoapClient(zimbra.openStream);
    const client = new MailClient(soap, {
      userId: 'user-bg',
      deviceKey: () => KEY,
      mailAddress: async () => ADDRESS,
      noSchoolAddress: async () => false,
    });
    client.retireConnectionOffScreen((reason) => soap.retire(reason));
    expect(await client.session.resume()).toBe(true);
    expect(zimbra.streams).toHaveLength(1);
    const before = zimbra.streams[0];

    // Home: the page leaves the screen. Its idle connection is retired at once.
    foreground(false);
    expect(before.ended).toBe(true);
    // Meanwhile the server reset it - nothing may be written on it any more.
    before.onWrite = () => before.finish({ kind: 'failed', detail: 'read_failed: reset by peer' });

    // The notice is tapped: the app comes back and the thread opens.
    foreground(true);
    const conversation = await client.api.conversation('-40');
    expect(conversation.id).toBe('-40');
    expect(zimbra.streams).toHaveLength(2);
    expect(before.written).toHaveLength(2); // AuthRequest, GetInfoRequest - never the GetConv
    expect(zimbra.streams[1].written).toHaveLength(1);
    await client.end('test');
  });

  it('a connection opened OFF screen (a background refresh) is not the one a tap uses after the return', async () => {
    await rememberMailPassword('user-bg3', KEY, { account: ADDRESS, password: 'pw' });
    const zimbra = mailbox();
    const soap = new ZimbraSoapClient(zimbra.openStream);
    const client = new MailClient(soap, {
      userId: 'user-bg3',
      deviceKey: () => KEY,
      mailAddress: async () => ADDRESS,
      noSchoolAddress: async () => false,
    });
    client.retireConnectionOffScreen((reason) => soap.retire(reason));
    await client.session.resume();
    foreground(false);
    // Off screen, the iOS background refresh (or a watcher's delta) reads the mailbox.
    await client.api.conversation('-40');
    expect(zimbra.streams).toHaveLength(2);
    const offScreen = zimbra.streams[1];
    foreground(true);
    expect(offScreen.ended).toBe(true);
    await client.api.conversation('-40');
    expect(zimbra.streams).toHaveLength(3);
    expect(offScreen.written).toHaveLength(1);
    await client.end('test');
  });

  it('a call in flight when the app leaves finishes; the next call after the return opens a new connection', async () => {
    await rememberMailPassword('user-bg2', KEY, { account: ADDRESS, password: 'pw' });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let holdNext = false;
    const zimbra = new FakeZimbra(async (r) => {
      if (holdNext && r.soap?.name === 'GetConvRequest') {
        holdNext = false;
        await held;
      }
      return mailbox().answer(r);
    });
    const soap = new ZimbraSoapClient(zimbra.openStream);
    const client = new MailClient(soap, {
      userId: 'user-bg2',
      deviceKey: () => KEY,
      mailAddress: async () => ADDRESS,
      noSchoolAddress: async () => false,
    });
    client.retireConnectionOffScreen((reason) => soap.retire(reason));
    await client.session.resume();
    holdNext = true;
    const opening = client.api.conversation('-40');
    await vi.waitFor(() => expect(zimbra.soapNames).toContain('GetConvRequest'));
    foreground(false);
    expect(zimbra.streams[0].ended).toBe(false);
    release();
    await expect(opening).resolves.toMatchObject({ id: '-40' });
    await vi.waitFor(() => expect(zimbra.streams[0].ended).toBe(true));
    foreground(true);
    await client.api.conversation('-40');
    expect(zimbra.streams).toHaveLength(2);
    await client.end('test');
  });
});
