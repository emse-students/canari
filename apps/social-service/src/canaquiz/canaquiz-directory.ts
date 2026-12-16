import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

/**
 * What a game reads about its MEMBERS from the account tables it shares a database with: the display
 * name a member plays under when the host did not switch pseudonyms on, and the character bound to
 * their account (core-service `canaquiz_characters`, drawn in a live game). A port, so a spec swaps it.
 */
export abstract class CanaquizDirectory {
  /** The member's display name, or null when there is none to show. */
  abstract displayNameOf(userId: string): Promise<string | null>;
  /**
   * The characters (the stored spec, validated by the client's own `validateCharacter`) of the given
   * PLAYERS, keyed by player id. A guest has the one it drew at join (stored with the player); a member the account's; neither has no entry.
   */
  abstract charactersOf(playerIds: readonly string[]): Promise<Map<string, unknown>>;
}

@Injectable()
export class SqlCanaquizDirectory extends CanaquizDirectory {
  private readonly logger = new Logger(SqlCanaquizDirectory.name);

  constructor(@InjectDataSource() private readonly ds: DataSource) {
    super();
  }

  async displayNameOf(userId: string): Promise<string | null> {
    const rows: { displayName: string | null }[] = await this.ds.query(
      `SELECT "displayName" FROM users WHERE id = $1`,
      [userId]
    );
    const name = rows[0]?.displayName?.trim();
    if (!name) this.logger.debug(`[CANAQUIZ] member ${userId.slice(0, 8)} has no display name`);
    return name || null;
  }

  async charactersOf(playerIds: readonly string[]): Promise<Map<string, unknown>> {
    if (playerIds.length === 0) return new Map();
    const rows: { id: string; spec: unknown }[] = await this.ds.query(
      `SELECT p."id" AS id, COALESCE(c."spec", p."character") AS spec
         FROM quiz_players p LEFT JOIN canaquiz_characters c ON c."userId" = p."userId"
        WHERE p."id" = ANY($1::uuid[]) AND COALESCE(c."spec", p."character") IS NOT NULL`,
      [playerIds]
    );
    return new Map(rows.map((r) => [r.id, r.spec]));
  }
}
