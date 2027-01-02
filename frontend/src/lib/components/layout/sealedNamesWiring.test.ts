/**
 * Source guards for the shell's half of sealed names, slice E2b - the same pattern as
 * `removalWiring.test.ts`, for components no unit test mounts:
 * - a join re-reads the opened records ONLY when the event drew the salon on this device (the server
 *   sends a join to every member: a re-read per join would be a read storm for nothing);
 * - a `channel.updated` never triggers a re-read (its record is not written yet when it arrives);
 * - the "removed from" toast names the row the device shows;
 * - the /c/join page redeems the GRANT of the fragment, never the whole named form.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');
const shell = read('src/lib/components/layout/ChatBackgroundService.svelte');
const joinPage = read('src/routes/c/join/[token]/+page.svelte');

function handlerOf(name: string, length = 4500): string {
  const start = shell.indexOf(`${name}: (`);
  expect(start).toBeGreaterThan(-1);
  return shell.slice(start, start + length);
}

describe('ChatBackgroundService - the sealed names wiring', () => {
  it('a join re-reads only for a salon the event drew, in a community already held', () => {
    const joined = handlerOf('onChannelMemberJoined');
    expect(joined).toContain(
      'const salonIsNew = globalChannels.salonNameOf(channelConversationId) === null;'
    );
    expect(joined).toMatch(
      /if \(!communityIsNew && salonIsNew\) \{\s*void globalChannels\.refreshOpenedNames\(/
    );
    expect(joined.match(/refreshOpenedNames/g)).toHaveLength(1);
  });

  it('a channel.updated never triggers a re-read', () => {
    const updated = handlerOf('onChannelUpdated', 2500);
    expect(updated).not.toContain('refreshOpenedNames');
  });

  it('a written state record re-reads the community by its id, through the coalesced call', () => {
    const written = handlerOf('onStateRecordWritten', 900);
    expect(written).toMatch(
      /void globalChannels\.refreshOpenedNames\(\s*channelsCtx\(\),\s*\{ workspaceDbId: event\.workspaceId \}/
    );
    expect(written.match(/refreshOpenedNames/g)).toHaveLength(1);
  });

  it('a state seed re-reads the community through the same coalesced call', () => {
    expect(shell).toMatch(
      /setGraineStateSeedListener\(\(workspaceIds\) => \{[\s\S]{0,200}void globalChannels\.refreshOpenedNames\(\s*channelsCtx\(\),\s*\{ workspaceDbId: workspaceId \}/
    );
    expect(shell).toContain('setGraineStateSeedListener(null);');
  });

  it('the removed-from toast names the row the device shows, read before the row goes', () => {
    const kicked = handlerOf('onChannelMemberKicked', 6000);
    expect(kicked).toContain('globalChannels.salonNameOf(channelConversationId)');
    expect(kicked).toContain('m.channel_removed_from_channel({ channel: removedSalonName })');
    expect(kicked.indexOf('salonNameOf(channelConversationId)')).toBeLessThan(
      kicked.indexOf('globalChannels.removeChannelFromWorkspaces(channelConversationId)')
    );
  });
});

describe('/c/join/[token] - the named form of a link', () => {
  it('redeems the grant of the fragment, never the whole named form', () => {
    expect(joinPage).toContain('const { grant } = readCommunityInviteFragment(inviteFragment);');
    expect(joinPage).toContain('voucherFromInviteFragment(grant, currentUserId()');
    expect(joinPage).not.toContain('voucherFromInviteFragment(inviteFragment');
  });
});

describe('slice E2d - a community is reached by its id, never by its slug', () => {
  it('lands a fresh joiner through the id the accept answer carries', () => {
    expect(joinPage).toContain('const { workspaceId } = await channelService.acceptInvite');
    expect(joinPage).toContain('channelService.getWorkspaceDetailById(workspaceId)');
    expect(joinPage).not.toContain('getWorkspaceBySlug');
  });

  it('the admin panel and the role grid read the detail by the community id', () => {
    const panel = read('src/lib/components/sidebar/SidebarCommunityAdminPanel.svelte');
    const roles = read('src/lib/utils/chat/communityRolesRead.ts');
    expect(panel).toContain('channelService.getWorkspaceDetailById(workspaceDbId)');
    expect(panel).toContain('readCommunityRoles(workspaceDbId)');
    expect(panel).not.toContain('getWorkspaceBySlug');
    expect(roles).toContain('getWorkspaceDetailById(workspaceId)');
    expect(roles).not.toContain('getWorkspaceBySlug');
  });

  it('a community row with no id is a user-facing error and an accusing log, never a blank panel', () => {
    const panel = read('src/lib/components/sidebar/SidebarCommunityAdminPanel.svelte');
    expect(panel).toMatch(
      /Log\.w\('ADMIN', 'ERROR the community row holds no id: the members are not read'\);\s*membersError = m\.chat_community_load_members_error\(\);/
    );
    expect(panel).toMatch(
      /Log\.w\('ADMIN', 'ERROR the community row holds no id: the roles are not read'\);\s*rolesError = m\.chat_community_roles_load_error\(\);/
    );
    expect(joinPage).toContain("Log.w('JOIN', 'ERROR the accept answer carries no community id");
    expect(joinPage).not.toContain('console.warn');
  });

  it('the delete dialog compares the typed text with the shown name on the device (row 7)', () => {
    const panel = read('src/lib/components/sidebar/SidebarCommunityAdminPanel.svelte');
    expect(panel).toMatch(/requireText: name,/);
    expect(panel).toContain("onDeleteWorkspace?.(selectedWorkspace?.workspaceDbId ?? '', name);");
  });
});

describe('useChannelWorkspaces - the automatic heal of the sealed names', () => {
  const composable = read('src/lib/composables/useChannelWorkspaces.svelte.ts');

  it('queues only a community the viewer MANAGES, after the key-group join and the session check', () => {
    // MUTATION: dropping the viewerCanManage condition queues every member's device.
    const queued = composable.indexOf(
      'if (sidebarWorkspace.viewerCanManage) queueAutoHeal(workspaceId);'
    );
    const joined = composable.indexOf('const join = await keyGroupJoined;');
    const asserted = composable.indexOf('assertListingSession(session, `the salon entries of');
    expect(joined).toBeGreaterThan(-1);
    expect(asserted).toBeGreaterThan(joined);
    expect(queued).toBeGreaterThan(asserted);
    expect(composable.match(/queueAutoHeal\(/g)).toHaveLength(1);
  });

  it('starts the queue only once the whole boot walk has settled, never awaited', () => {
    // MUTATION: draining inside loadCommunitySalons runs the heals beside the boot reads.
    const settled = composable.indexOf('outcomes = await Promise.allSettled(');
    const released = composable.indexOf('bootReads.release();', settled);
    const drained = composable.indexOf('void drainAutoHeals();');
    expect(settled).toBeGreaterThan(-1);
    expect(released).toBeGreaterThan(settled);
    expect(drained).toBeGreaterThan(released);
    expect(composable.match(/drainAutoHeals\(/g)).toHaveLength(1);
  });
});

describe('slice E2c - the salon names the native push title is composed from', () => {
  it('the shell restates the rail names under the account the LIST was drawn for', () => {
    expect(shell).toContain('heldSalonNames(globalChannels.channelWorkspaces)');
    expect(shell).toContain('globalChannels.workspacesOwner,\n          heldSalonNames(');
    expect(shell).toMatch(
      /openChannelNameMirror\(account\);\s*\}\s*void mirrorChannelNames\(account, salons\)/
    );
  });

  it('both sign-out paths remove the copy', () => {
    expect(read('src/lib/stores/user.ts')).toContain("one('salon names', forgetChannelNameMirror)");
    // The sign-out AWAITS the removal rather than firing it.
    expect(read('src/lib/stores/auth.ts')).toContain('await nameCopiesForgotten;');
    expect(read('src/lib/composables/session/sessionAuth.ts')).toContain(
      'void forgetChannelNameMirror(userIdToReset)'
    );
  });
});

describe('ChatBackgroundService - the nickname record signal (N4 preparation)', () => {
  it('a written NICKNAME record re-reads the nicknames, coalesced, and never the names', () => {
    const written = handlerOf('onStateRecordWritten', 900);
    // MUTATION: dropping the branch sends a nickname event to the names' re-read.
    expect(written).toMatch(
      /if \(event\.kind === 'nickname'\) \{[^}]*void refreshMemberNickname\(\s*event\.workspaceId,\s*event\.memberId/
    );
  });
});

describe('a community leaving the device ends its nickname machinery (N4 preparation)', () => {
  it('forgetWorkspaceRepairState forgets the roster, the wanted re-seals and the list read state', () => {
    const repair = read('src/lib/utils/graine/repair.ts');
    const at = repair.indexOf('export function forgetWorkspaceRepairState(');
    // The WHOLE function: up to its closing brace at column 0.
    const body = repair.slice(at, repair.indexOf('\n}\n', at));
    // MUTATION: dropping a call leaves a left community's roster or in-flight list read alive.
    for (const call of [
      'forgetOpenedNicknames(workspaceId)',
      'forgetCommunityRoster(workspaceId)',
      'forgetWantedNicknamesOf(userId, workspaceId)',
      'forgetNicknameListState(workspaceId)',
    ]) {
      expect(body).toContain(call);
    }
  });
});

describe('sign-out ends the nickname machinery of the account (N4 preparation)', () => {
  it('clearUserLocally resets the records, the rosters and the list read state (the wanted nicknames are durable, per account)', () => {
    const user = read('src/lib/stores/user.ts');
    for (const call of [
      'resetOpenedNicknames();',
      'resetCommunityRoster();',
      'resetNicknameListState();',
    ]) {
      expect(user).toContain(call);
    }
  });
});
