import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Unique } from 'typeorm';

/**
 * A member LEFT A CONVERSATION BY THEMSELVES and the signed `memberLeft` notice may never have
 * reached the others (owner, 2027-01-02, RM-8). A leave made with no network loses that frame for
 * good: it must be encrypted with state the leave then drops. The server already knows who leaves a
 * group, so this row tells it nothing new; every member draws the "X left" line from it.
 *
 * Written by `removeGroupMember` for a self-removal that names its notice's message id, in the same
 * transaction under the seat lock. `noticeId` IS that id, so a member who did receive the signed
 * notice already holds the row and draws nothing twice. Served by `POST mls/group-rosters` to members
 * whose seat predates the departure. Deleted with the group (`GROUP_OWNED_TABLES`) and the account.
 */
@Entity('dm_group_departures')
@Unique('UQ_dm_group_departures_notice', ['groupId', 'noticeId'])
export class GroupDeparture {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'PK_dm_group_departures' })
  id: string;

  /** Conversation the person left. */
  @Column({ type: 'uuid' })
  groupId: string;

  /** Person who left. */
  @Column({ type: 'varchar', length: 255 })
  userId: string;

  /** Message id of the `memberLeft` notice the leaver tried to send: the id the line is drawn under. */
  @Column({ type: 'uuid' })
  noticeId: string;

  /** When the server recorded the departure (database clock, as `GroupMember.joinedAt`). */
  @CreateDateColumn()
  leftAt: Date;
}
