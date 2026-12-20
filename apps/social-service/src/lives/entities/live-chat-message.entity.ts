import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Live } from './live.entity';

/**
 * One message of a live's chat (WP-L6, migration 098; docs/wiki/services/lives-chat.md "How it works today").
 *
 * `sealed` is CIPHERTEXT under the live key (C12) - the server never reads a message. A hidden
 * message has it ERASED (`sealed = NULL`, `hiddenAt` set: the CHECK ties the two) and a NEW `seq`,
 * so every viewer's next poll carries the tombstone (C14). The row goes with its live (C2).
 */
@Entity('live_chat_messages')
@Index('live_chat_messages_seq', ['liveId', 'seq'], { unique: true })
@Index('live_chat_messages_client', ['liveId', 'authorId', 'clientId'], { unique: true })
@Index('live_chat_messages_author_idx', ['authorId', 'createdAt'])
@Index('live_chat_messages_replay_idx', ['replayPostId', 'seq'], {
  where: '"replayPostId" IS NOT NULL',
})
@Check('live_chat_messages_hidden', `("hiddenAt" IS NULL) = (sealed IS NOT NULL)`)
@Check(
  'live_chat_messages_replay_shape',
  `(("replayPostId" IS NULL) = ("atMs" IS NULL)) AND ("atMs" IS NULL OR "atMs" >= 0)`
)
export class LiveChatMessage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  liveId: string;

  /** Foreign key `live_chat_messages_live_fk`: the chat goes with its live. */
  @ManyToOne(() => Live, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'liveId', foreignKeyConstraintName: 'live_chat_messages_live_fk' })
  live?: Live;

  /** From `lives.chatSeq`, under the live's row lock (C4); reassigned by a hide. */
  @Column({ type: 'integer' })
  seq: number;

  /** The author - a 64-char hex user id, never a uuid. */
  @Column({ type: 'varchar', length: 255 })
  authorId: string;

  /** The client's idempotence key (C5), also bound into the seal's AAD (C12). */
  @Column({ type: 'uuid' })
  clientId: string;

  /** `iv + ciphertext + tag` under the live key; NULL once hidden. */
  @Column({ type: 'bytea', nullable: true })
  sealed: Buffer | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  hiddenAt: Date | null;

  /**
   * The accounts this line told of a mention (migration 154): the declared candidates narrowed to
   * those who may see the live. The per-person window and the one-time fan-out read it.
   */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  mentionedUserIds: string[];

  /**
   * The replay post this line is KEPT with (migration 238, owner 2026-12-17): set at the replay's
   * publication, `ON DELETE CASCADE` so the database deletes the line in the statement that deletes
   * the post, whatever deletes it. NULL while the live runs and for a live with no replay.
   */
  @Column({ type: 'uuid', nullable: true })
  replayPostId: string | null;

  /**
   * Consent recorded AT WRITE TIME: the line was sent while the switch was on by a client that drew the
   * notice. Only such a line is kept with the replay (migration 238).
   */
  @Column({ type: 'boolean', default: false })
  replayConsent: boolean;

  /** Where the line sits on the replay's time line, ms from its first segment; NULL with `replayPostId`. */
  @Column({ type: 'integer', nullable: true })
  atMs: number | null;
}
