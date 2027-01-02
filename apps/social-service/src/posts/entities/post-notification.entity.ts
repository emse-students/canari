import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

/** TypeORM entity representing a notification triggered by a comment or reply on a post. */
@Entity('post_notifications')
// The bell's page walks a reader's rows newest first and stops with the page (migration 126,
// `bellPageQuery`). Declared under the migration's NAME so a `TYPEORM_SYNCHRONIZE=1` boot keeps it
// rather than dropping an index it does not know. The decorator cannot say DESC (TypeORM has no
// per-column order on `@Index`) and synchronize compares an index by name and columns, not order,
// so it leaves the migration's DESC index as it is; on a schema synchronize builds itself the index
// is ASC, which PostgreSQL scans BACKWARD for `ORDER BY "createdAt" DESC` - the same plan.
@Index('IDX_post_notifications_recipient_created', ['recipientId', 'createdAt'])
// The sweep deletes by "expiresAt" (migration 262).
@Index('IDX_post_notifications_expires_at', ['expiresAt'])
export class PostNotification {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  @Index()
  recipientId: string;

  @Column()
  type: string; // 'comment' | 'reply' | 'reaction' | 'mention' | 'form_reminder'

  @Column()
  postId: string;

  @Column()
  actorId: string;

  @Column({ nullable: true })
  actorName: string;

  /**
   * The association the row speaks for - an `association_post` or `association_repost`, a mention
   * in an association's post, a proposal, a booking, an association's live. On the first two
   * `actorId` is the MEMBER who acted in its name (see
   * `PostAnnounceScheduler.announceAssociationPost`): stored, never served
   * (`withholdPublishingMember`). A mention in an association's post stores no member at all.
   */
  @Column({ type: 'uuid', nullable: true })
  associationId: string | null;

  /** Denormalized alongside `actorName`, same staleness tradeoff: a later logo change does not
   *  retroactively rewrite an old notification's picture. */
  @Column({ type: 'text', nullable: true })
  associationLogoUrl: string | null;

  @Column()
  text: string;

  /**
   * Structured facts of a notice that a client draws in its own locale; NULL for every row written
   * before migration 117 and every type that carries none. A booking notice holds
   * `{ place, startsAt, timeZone, word }` (`BookingNoticeMeta`); `text` keeps the word, else the
   * place, for older clients, and is never parsed.
   */
  @Column({ type: 'jsonb', nullable: true })
  meta: Record<string, unknown> | null;

  /**
   * The comment this row is ABOUT, set by every row a comment writes (`comment`, `reply`, and a
   * `mention` in a comment); NULL otherwise, and on every row written before migration 132. It is
   * how the bell tells a comment's mention from a post's.
   */
  @Column({ type: 'varchar', length: 255, nullable: true })
  commentId: string | null;

  @Column({ default: false })
  read: boolean;

  @CreateDateColumn()
  createdAt: Date;

  /**
   * When the sweep deletes this notification (migration 262): STAMPED BY A DATABASE TRIGGER at the insert from
   * the admin's retention setting, so a changed duration moves no stored row. Never written by the app
   * (`insert: false`), and nullable here only so a `synchronize`d dev schema, which has no trigger,
   * still accepts a row; the migrations make it NOT NULL (263).
   */
  @Column({ type: 'timestamptz', nullable: true, insert: false, update: false })
  expiresAt: Date | null;
}
