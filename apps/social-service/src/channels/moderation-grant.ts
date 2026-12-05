import { In, type Repository } from 'typeorm';
import type { ChannelRole } from './entities/channel-role.entity';
import type { ChannelMember } from './entities/channel-member.entity';
import { asUuidSql } from '../common/sql-uuid';
import { MODERATION_GRANTING_STORED_KEYS, roleGrantsModeration } from './permissions';

/**
 * Whether a community member holds the moderation grant (`channel.moderate`, or a permission
 * subsuming it) through any of their roles - read from the role ROWS, at the moment of the request.
 *
 * The one server-side reading of the decision a client is handed as `viewerCanModerate`: every
 * moderation entry point asks it here (pin, delete, close a poll in `ChannelService`; a community
 * nickname in `CommunityNicknamesService`), so a menu offering the action and the endpoint refusing
 * it cannot disagree.
 */
export async function memberCanModerate(
  roles: Repository<ChannelRole>,
  member: Pick<ChannelMember, 'roleIds'>
): Promise<boolean> {
  if (!member.roleIds?.length) return false;
  const held = await roles.find({ where: { id: In(member.roleIds) } });
  return held.some((r) => roleGrantsModeration(r.permissions));
}

/**
 * SQL twin of {@link memberCanModerate}: the `channel_members` row `member` holds the moderation grant
 * through one of its roles. The two `simple-array` columns are comma-separated text, split here; the
 * stored keys include the legacy spellings the entity normalizes on load, so a raw read answers as
 * the loaded one (proved together in `bde-moderation.integration.spec.ts`). For the statements that
 * choose or re-check WHO a community's reported nickname is told to (owner, 2026-12-01).
 *
 * The role ids are compared on the primary key's OWN type, so each is one probe of its index: every
 * stored id is shape-checked before its `::uuid` cast (`asUuidSql`), so a malformed entry matches
 * nothing instead of failing the whole statement - the bell included.
 */
export function memberCanModerateSql(member: string): string {
  const keys = MODERATION_GRANTING_STORED_KEYS.map((k) => `'${k}'`).join(', ');
  return `EXISTS (SELECT 1 FROM channel_roles cg_role
      WHERE cg_role.id = ANY(ARRAY(SELECT ${asUuidSql('btrim(cg_rid)')}
          FROM unnest(string_to_array(${member}."roleIds", ',')) cg_rid))
        AND string_to_array(cg_role.permissions, ',') && ARRAY[${keys}]::text[])`;
}
