import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHANNEL_NOT_FOUND } from '$lib/services/ChannelService';
import {
  WORDED_COMMUNITY_REFUSAL_CODES,
  describeCommunityRefusal,
  permissionsOfRefusalBody,
} from './communityErrors';

describe('describeCommunityRefusal', () => {
  it('names a departure that could not be completed, as a retry', () => {
    expect(describeCommunityRefusal('DEPARTURE_SUPERSEDED')).toBe(
      m.chat_community_departure_retry_error()
    );
  });

  it('names each permission-bound refusal social-service types', () => {
    expect(describeCommunityRefusal('REMOVAL_EXCEEDS_ACTOR')).toBe(
      m.chat_community_removal_exceeds_actor_error()
    );
    expect(describeCommunityRefusal('ROLE_CHANGE_EXCEEDS_ACTOR')).toBe(
      m.chat_community_role_change_exceeds_actor_error()
    );
    expect(describeCommunityRefusal('INVITE_ROLE_NOT_GRANTABLE')).toBe(
      m.chat_invite_role_not_grantable_error()
    );
  });

  it('names a salon access edit raced by another one, as a retry', () => {
    expect(describeCommunityRefusal('CHANNEL_ACCESS_CHANGED')).toBe(
      m.chat_channel_access_changed_error()
    );
  });

  it('names a salon grant of someone no longer in the community, apart from a race', () => {
    expect(describeCommunityRefusal('CHANNEL_GRANTEE_NOT_MEMBER')).toBe(
      m.chat_channel_grantee_not_member_error()
    );
    expect(m.chat_channel_grantee_not_member_error()).not.toBe(
      m.chat_channel_access_changed_error()
    );
  });

  it('names a role change raced by another edit of the member, as a retry', () => {
    expect(describeCommunityRefusal('MEMBER_CHANGED_MEANWHILE')).toBe(
      m.chat_community_member_changed_error()
    );
  });

  it('keeps the caller generic line for a code it does not know, or none', () => {
    expect(describeCommunityRefusal('SOMETHING_ELSE')).toBeNull();
    expect(describeCommunityRefusal(undefined)).toBeNull();
    expect(describeCommunityRefusal(null)).toBeNull();
  });

  it('names each refusal of a community creation', () => {
    expect(describeCommunityRefusal('COMMUNITY_NAME_INVALID')).toBe(
      m.chat_community_name_invalid_error()
    );
    expect(describeCommunityRefusal('COMMUNITY_SLUG_INVALID')).toBe(
      m.chat_community_slug_invalid_error()
    );
    expect(describeCommunityRefusal('COMMUNITY_CREATION_RATE')).toBe(
      m.chat_community_creation_rate_error()
    );
    expect(describeCommunityRefusal('COMMUNITY_OWNED_LIMIT')).toBe(
      m.chat_community_owned_limit_error()
    );
  });
});

describe('the shared community and salon refusals social-service codes', () => {
  /** The code constants of `community-refusals.ts`, read from the source, as the drift test does. */
  function serverCodes(): string[] {
    const source = readFileSync(
      join(process.cwd(), '..', 'apps/social-service/src/channels/community-refusals.ts'),
      'utf8'
    );
    return [...source.matchAll(/^export const ([A-Z_]+) = '[A-Z_]+';$/gm)].map((hit) => hit[1]);
  }

  it('words every code the server registry names, so none falls back to a status', () => {
    const served = serverCodes();
    expect(served.length).toBeGreaterThan(0);
    expect(served.filter((code) => !WORDED_COMMUNITY_REFUSAL_CODES.includes(code))).toEqual([]);
  });

  it('gives each a sentence of its own', () => {
    const sentences = serverCodes().map((code) => describeCommunityRefusal(code));
    expect(sentences.every((s) => typeof s === 'string' && s.length > 0)).toBe(true);
    expect(new Set(sentences).size).toBe(sentences.length);
  });

  it('ties the client own CHANNEL_NOT_FOUND constant to the server registry', () => {
    expect(serverCodes()).toContain(CHANNEL_NOT_FOUND);
  });

  it('names the missing permission when the body carries it, and stays generic otherwise', () => {
    const named = describeCommunityRefusal('COMMUNITY_PERMISSION_MISSING', ['channel.manage']);
    expect(named).toBe(
      m.chat_community_permission_missing_named_error({
        permission: m.chat_permission_manage_channel_label(),
      })
    );
    expect(describeCommunityRefusal('COMMUNITY_PERMISSION_MISSING', ['unknown.key'])).toBe(
      m.chat_community_permission_missing_error()
    );
    expect(describeCommunityRefusal('COMMUNITY_PERMISSION_MISSING')).toBe(
      m.chat_community_permission_missing_error()
    );
  });

  it('reads the permissions off a raw refusal body, and nothing off prose', () => {
    expect(
      permissionsOfRefusalBody(
        '{"code":"COMMUNITY_PERMISSION_MISSING","permissions":["role.manage"],"message":"x"}'
      )
    ).toEqual(['role.manage']);
    expect(permissionsOfRefusalBody('Missing MANAGE_ROLES permission')).toEqual([]);
    expect(permissionsOfRefusalBody('{"code":"X"}')).toEqual([]);
  });
});
