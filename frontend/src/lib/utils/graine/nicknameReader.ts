/**
 * The device's reader of the sealed community NICKNAME records (sealed nicknames, step N3): asks the
 * server for the community's records (`GET workspaces/:id/nickname-records`), opens each with the
 * names' own checks ({@link openSealedRow}), and answers what opened, which the caller holds (under its
 * own read sequence) for the member list, the `workspace.updated` event and the moderators' report comparison.
 *
 * What differs from the names' reader, each a reason: the table is per MEMBER (a record's place is
 * `state1:nickname:<community>:<member>`), a nickname never has a heal (the plaintext is the
 * authority until N4), the ask-once ledger has a key of its own (the names' read prunes it by the
 * sessions ITS answer names, and would free every nickname ask), and a record's clear `isReset`
 * column must agree with the sealed `null`, which the server cannot check.
 *
 * Protocol: `docs/wiki/protocols/sealed-nicknames.md`.
 */

import { channelService, type NicknameRecordRowDto } from '$lib/services/ChannelService';
import { noteMissingSeed } from './repair';
import { requireGraineRuntime, isGraineReady } from './runtime';
import { pruneStateAsks } from './stateReadLedger';
import type { OpenedNicknames, OpenedNickname } from './openedNicknames';
import { openSealedRow, type StateReaderDeps } from './stateReader';

/** The marker an erased account's records carry as their minter (the server's `[deleted]`). */
export const ERASED_MINTER_MARKER = '[deleted]';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a read needs from outside: the names' deps, with the nickname route in place of the names'. */
export type NicknameReaderDeps = Omit<StateReaderDeps, 'api'> & {
  api: {
    getNicknameRecords(
      workspaceId: string,
      memberId?: string
    ): ReturnType<typeof channelService.getNicknameRecords>;
  };
};

/** The ask-once ledger key of a community's nicknames: never the names' (see the file comment). */
export const nicknameAskKey = (workspaceId: string): string =>
  `nickname:${workspaceId.toLowerCase()}`;

function defaultDeps(): NicknameReaderDeps {
  const rt = requireGraineRuntime('read a sealed nickname record');
  return {
    userId: rt.userId,
    storage: rt.storage,
    deviceKey: rt.deviceKey,
    engine: () => rt.mlsService.graineSignatureEngine(),
    api: channelService,
    askForSeed: (stateChannelId, sessionId, minterUserId) =>
      noteMissingSeed(stateChannelId, sessionId, minterUserId, undefined, 'unreadable-row'),
  };
}

async function openNicknameRow(
  deps: NicknameReaderDeps,
  workspaceId: string,
  row: NicknameRecordRowDto
): Promise<{ memberId: string; opened: OpenedNickname } | null> {
  const memberId = typeof row?.memberId === 'string' ? row.memberId.toLowerCase() : '';
  if (!UUID.test(memberId) || typeof row.isReset !== 'boolean') {
    console.warn(
      '[STATE] a nickname record of the answer names no member or no reset flag: ignored'
    );
    return null;
  }
  let endorsedSender = '';
  const body = await openSealedRow(
    deps,
    workspaceId,
    { kind: 'nickname', workspaceId: workspaceId.toLowerCase(), memberId },
    row,
    {
      askKey: nicknameAskKey(workspaceId),
      label: 'nickname',
      erasedMinterMarker: ERASED_MINTER_MARKER,
      onVouched: (sender) => {
        endorsedSender = sender;
      },
      // THE CLEAR COLUMN AND THE SIGNED BODY MUST AGREE ON THE RESET: the server lets the member a
      // record names write ONLY a reset, and decides it from the column it cannot check against the
      // sealed text. A record claiming a reset while sealing a name (or the reverse) is a writer
      // lying to that guard: refused, accused, and not noted.
      agrees: (b) => {
        if (b.content.kind !== 'nickname') return false;
        if (row.isReset !== (b.content.nickname === null)) {
          console.error(
            `[STATE] ACCUSATION: the nickname record of session ${row.sessionId.slice(0, 8)} states isReset=${row.isReset} but seals ${b.content.nickname === null ? 'a reset' : 'a name'}: refused`
          );
          return false;
        }
        return true;
      },
    }
  );
  if (!body || body.content.kind !== 'nickname') return null;
  return {
    memberId,
    opened: {
      nickname: body.content.nickname,
      basedOnPlainRev: body.basedOnPlainRev,
      // The ENDORSED sender, never the row's clear column: the authority check judges who signed.
      minterUserId: endorsedSender,
      isReset: row.isReset,
    },
  };
}

/**
 * Reads and opens every current nickname record of a community. Resolves to null when the records could not be read at all (the plaintext stays the
 * authority, said here); never throws. A record that does not open is absent from the map: the
 * plaintext then names that member.
 */
export async function readOpenedNicknames(
  workspaceId: string,
  deps?: NicknameReaderDeps,
  onlyMemberId?: string
): Promise<OpenedNicknames | null> {
  console.debug(
    `[STATE] reading the opened nicknames of community ${workspaceId.slice(0, 8)}${onlyMemberId ? ` (member ${onlyMemberId.slice(0, 8)} only)` : ''}`
  );
  let d: NicknameReaderDeps;
  let records: NicknameRecordRowDto[];
  try {
    if (!deps && !isGraineReady()) {
      console.debug('[STATE] no Graine runtime yet: the nicknames stay the plaintext');
      return null;
    }
    d = deps ?? defaultDeps();
    const answer = await d.api.getNicknameRecords(workspaceId, onlyMemberId);
    if (!Array.isArray(answer?.records)) throw new Error('the answer carries no records list');
    records = answer.records;
  } catch (e) {
    console.warn(
      `[STATE] the nickname records could not be read, the nicknames stay the plaintext: ${String(e)}`
    );
    return null;
  }
  // A targeted answer names ONE member's session: pruning by it would free every other ask.
  if (!onlyMemberId) {
    pruneStateAsks(nicknameAskKey(workspaceId), new Set(records.map((r) => r.sessionId)));
  }
  // ONE RECORD PER MEMBER: the server serves one current row each. A second row for a member is a
  // server fault or a lie; the higher counter is kept (a device never goes backwards) and the other
  // is accused and never opened, so the answer's ORDER decides nothing.
  const byMember = new Map<string, NicknameRecordRowDto>();
  for (const row of records) {
    const key = typeof row?.memberId === 'string' ? row.memberId.toLowerCase() : '';
    const kept = byMember.get(key);
    if (kept) {
      console.error(
        `[STATE] ACCUSATION: two nickname records are served for member ${key.slice(0, 8)} (counters ${kept.counter} and ${row.counter}): the higher is kept`
      );
      if (!(row.counter > kept.counter)) continue;
    }
    byMember.set(key, row);
  }
  const opened = new Map<string, OpenedNickname>();
  for (const row of byMember.values()) {
    try {
      const one = await openNicknameRow(d, workspaceId, row);
      if (one) opened.set(one.memberId, one.opened);
    } catch (e) {
      console.error(
        `[STATE] a nickname record of community ${workspaceId.slice(0, 8)} failed to read: ${String(e)}`
      );
    }
  }
  console.info(
    `[STATE] community ${workspaceId.slice(0, 8)}: ${records.length} nickname record(s) served, ${opened.size} opened`
  );
  return opened;
}
