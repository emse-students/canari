import { Entity, PrimaryColumn, Column, CreateDateColumn, Index } from 'typeorm';

/**
 * THE DURABLE "HAVE I ALREADY TOLD THEM" OF AN ENTITY POST (migration 196, owner 2026-12-03).
 *
 * One row per (post, recipient): the announcement sweep writes the readers it tells, in the
 * statement that reads them; an association's repost writes the readers it tells, in the statement
 * that selects them. A reader whose pair exists is never told about the post again by a repost, whoever
 * reposts it. Deleted with the post (cascade) or the recipient's account. Read by nothing else.
 */
@Entity('post_told')
@Index('IDX_post_told_recipient', ['recipientId'])
export class PostTold {
  @PrimaryColumn({ type: 'uuid' })
  postId: string;

  /** The reader told. No foreign key: `users` is core-service's table. */
  @PrimaryColumn({ type: 'varchar', length: 255 })
  recipientId: string;

  /** Who wrote the pair: the announcement, a repost, or the migration's backfill. */
  @Column({ type: 'varchar', length: 16 })
  via: 'announce' | 'repost' | 'backfill';

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
