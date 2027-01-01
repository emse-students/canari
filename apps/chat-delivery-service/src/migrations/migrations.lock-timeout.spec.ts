import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A migration that locks a hot table (`queued_message`, which every send writes and every pull reads,
 * or `dm_group_membership_intervals`, which every history answer reads) must
 * give up rather than queue behind a long transaction: ALTER TABLE takes ACCESS EXCLUSIVE, and every
 * send and pull waits behind a lock request that is itself waiting. `SET lock_timeout` makes the
 * deploy fail loudly instead, and the migration is idempotent, so a re-run is safe.
 *
 * Asserted from 034 on, plus 033 (reviewed into the rule before it shipped); older migrations ran before the rule and are not re-run.
 */
const MIGRATIONS = join(process.cwd(), 'src', 'migrations');

function read(name: string): string {
  return readFileSync(join(MIGRATIONS, name), 'utf8');
}

/** The first statement that takes a lock on `queued_message`: an ALTER, an index on it, a drop. */
const LOCKS_QUEUE =
  /^\s*(ALTER\s+TABLE\s+queued_message|CREATE\s+(UNIQUE\s+)?INDEX[^;]*\bON\s+queued_message\b|DROP\s+INDEX)/im;

describe('a migration that locks queued_message', () => {
  it.each([
    '034_queued_payload.sql',
    '035_queued_message_addressed.sql',
    '058_queued_message_delivery_ran.sql',
    '244_drop_queued_message_content.sql',
    '247_drop_queued_message_recipient_device_index.sql',
    '248_queued_message_reaction_notice.sql',
  ])('%s sets a lock_timeout before it locks the table', (name) => {
    const sql = read(name);
    const timeout = sql.search(/^\s*SET\s+lock_timeout\s*=\s*'\d+s'\s*;/im);
    const lock = sql.search(LOCKS_QUEUE);

    expect(lock).toBeGreaterThanOrEqual(0);
    expect(timeout).toBeGreaterThanOrEqual(0);
    expect(timeout).toBeLessThan(lock);
  });

  it('034 builds its queued_message index CONCURRENTLY, partial, after dropping an INVALID leftover', () => {
    const sql = read('034_queued_payload.sql');
    const build = sql.search(
      /^\s*CREATE\s+INDEX\s+CONCURRENTLY\s+IF\s+NOT\s+EXISTS\s+"IDX_queued_message_payloadId"\s+ON\s+queued_message\s*\("payloadId"\)\s*WHERE\s+"payloadId"\s+IS\s+NOT\s+NULL\s*;/im
    );
    const dropInvalid = sql.search(
      /NOT\s+indisvalid[\s\S]*DROP\s+INDEX\s+"IDX_queued_message_payloadId"/i
    );

    expect(build).toBeGreaterThanOrEqual(0);
    expect(dropInvalid).toBeGreaterThanOrEqual(0);
    expect(dropInvalid).toBeLessThan(build);
    // A plain build of it anywhere would hold SHARE on the queue for the whole build.
    expect(sql).not.toMatch(
      /CREATE\s+INDEX\s+(IF\s+NOT\s+EXISTS\s+)?"IDX_queued_message_payloadId"/i
    );
  });
});

describe.each([
  [
    '033_group_membership_interval_admitted_at.sql',
    /^\s*ALTER\s+TABLE\s+dm_group_membership_intervals/im,
  ],
  // `push_token` is read by every send to find its destinations: the same reason, another table.
  ['037_push_token_session.sql', /^\s*ALTER\s+TABLE\s+"?push_token"?/im],
  // `dm_group_members` authorises every send's sender.
  ['038_group_member_awaiting_admission.sql', /^\s*ALTER\s+TABLE\s+"?dm_group_members"?/im],
  // `dm_groups` is read by every commit, `dm_group_membership_intervals` by every history answer.
  ['039_departure_seat_generation.sql', /^\s*ALTER\s+TABLE\s+"?dm_groups"?/im],
  // `revoked_device` is read by every device registration and every commit.
  ['040_revoked_device_reason.sql', /^\s*ALTER\s+TABLE\s+"?revoked_device"?/im],
  ['042_group_created_by.sql', /^\s*ALTER\s+TABLE\s+"?dm_groups"?/im],
  // A new table locks no existing one, but the rule is "never queue behind the catalogue".
  ['043_join_ask_pushes.sql', /^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+"?dm_join_ask_pushes"?/im],
  // `dm_device_group_memberships` is read by every send's fan-out and every commit.
  ['044_device_admission_base_epoch.sql', /^\s*ALTER\s+TABLE\s+"?dm_device_group_memberships"?/im],
  [
    '048_sent_frame_receipt.sql',
    /^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+"?dm_sent_frame_receipt"?/im,
  ],
  // A new table again: the hourly reports' ledger of what they already accused.
  [
    '049_report_accusations.sql',
    /^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+"?report_accusations"?/im,
  ],
  // `push_token` again: the push delivery record's two dates. The new table comes first, then the
  // ALTER - the timeout must precede both.
  [
    '054_push_delivery_records.sql',
    /^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+"?push_delivery_daily"?/im,
  ],
  ['054_push_delivery_records.sql', /^\s*ALTER\s+TABLE\s+"?push_token"?/im],
  // `dm_groups` again: the self kind's column, check and unique partial index.
  ['056_dm_groups_self_kind.sql', /^\s*ALTER\s+TABLE\s+"?dm_groups"?/im],
  ['056_dm_groups_self_kind.sql', /^\s*ALTER\s+TABLE\s+"?key_package"?/im],
  // A new table whose foreign key locks `dm_groups` (SHARE ROW EXCLUSIVE), which every commit writes:
  // the newest visible frame's receive time.
  [
    '057_dm_group_last_message.sql',
    /^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+"?dm_group_last_message"?/im,
  ],
  // `push_token` once more: the one-owner eviction's two indexes (a plain build holds SHARE on it).
  [
    '059_push_token_destination_indexes.sql',
    /^\s*CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"?\w+"?\s+ON\s+"?push_token"?/im,
  ],
  // `mls_group_info` is locked by every external commit (the admission gate's reading) and read by
  // every join: the provenance column of the commit gate's refusal.
  ['241_mls_group_info_written_by.sql', /^\s*ALTER\s+TABLE\s+"?mls_group_info"?/im],
  // `key_package` is read by every invitation and every send: the composed-titles capability column.
  ['243_key_package_composed_titles_version.sql', /^\s*ALTER\s+TABLE\s+"?key_package"?/im],
  // `push_token` a last time: the legacy wake boolean's drop.
  ['245_drop_push_token_wake_capable.sql', /^\s*ALTER\s+TABLE\s+"?push_token"?/im],
  // `dm_group_members` authorises every send: the unmapped role column's drop.
  ['250_drop_dm_group_members_role.sql', /^\s*ALTER\s+TABLE\s+"?dm_group_members"?/im],
])('a migration that locks another hot table: %s', (file, alters) => {
  it('sets a lock_timeout before it alters the table', () => {
    const sql = read(file);
    const timeout = sql.search(/^\s*SET\s+lock_timeout\s*=\s*'\d+s'\s*;/im);
    const alter = sql.search(alters);

    expect(alter).toBeGreaterThanOrEqual(0);
    expect(timeout).toBeGreaterThanOrEqual(0);
    expect(timeout).toBeLessThan(alter);
  });
});

describe('055_key_package_notification_state.sql', () => {
  it('sets a lock_timeout before it alters key_package, which every invitation reads', () => {
    const sql = read('055_key_package_notification_state.sql');
    const timeout = sql.search(/^\s*SET\s+lock_timeout\s*=\s*'\d+s'\s*;/im);
    const lock = sql.search(/^\s*ALTER\s+TABLE\s+"key_package"/im);
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(timeout).toBeGreaterThanOrEqual(0);
    expect(timeout).toBeLessThan(lock);
    // Idempotent, so a re-run after a lock_timeout failure is safe.
    expect(sql).toMatch(/ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+"notificationState"/i);
    expect(sql).toMatch(/ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+"notificationChannels"/i);
  });
});

describe('064_null_the_group_names_at_rest.sql', () => {
  it('sets a lock_timeout before it updates dm_groups, which every send reads', () => {
    const sql = read('064_null_the_group_names_at_rest.sql');
    const timeout = sql.search(/^\s*SET\s+lock_timeout\s*=\s*'\d+s'\s*;/im);
    const lock = sql.search(/^\s*UPDATE\s+dm_groups/im);

    expect(lock).toBeGreaterThanOrEqual(0);
    expect(timeout).toBeGreaterThanOrEqual(0);
    expect(timeout).toBeLessThan(lock);
  });
});
