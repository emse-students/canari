/// <reference types="jest" />

/**
 * THE LIVENESS CONNECTION'S CONFIG (media-index-postgres.ts, `livenessClientConfig`). Pinned because
 * the opposite shipped to CI: `pg-pool` hides `password` and `ssl.key` as non-enumerable, a spread of
 * `pool.options` dropped them, and the liveness client was refused by SCRAM at boot. Without a
 * database: constructing a pool opens no connection.
 */

import { Pool } from 'pg';
import { livenessClientConfig, mediaIndexPool } from './media-index-postgres';

const ENV = {
  DB_HOST: 'db.invalid',
  DB_PORT: '6543',
  DB_USERNAME: 'media',
  DB_PASSWORD: 'pool-password',
  DB_DATABASE: 'canari',
} as NodeJS.ProcessEnv;

describe('the liveness client config', () => {
  it("carries the pool's credentials, the password included", async () => {
    const pool = mediaIndexPool(ENV);
    try {
      const config = livenessClientConfig(pool);
      expect(config).toMatchObject({
        host: 'db.invalid',
        port: 6543,
        user: 'media',
        password: 'pool-password',
        database: 'canari',
      });
    } finally {
      await pool.end();
    }
  });

  it('carries the ssl key the pool hides, and its own session settings', async () => {
    const pool = new Pool({
      connectionString: 'postgres://u@db.invalid/canari',
      password: 'pw',
      ssl: { key: 'the-key', rejectUnauthorized: true },
      options: '-c search_path=s',
    });
    try {
      const config = livenessClientConfig(pool);
      expect(config.password).toBe('pw');
      expect(config.ssl).toEqual({ key: 'the-key', rejectUnauthorized: true });
      expect(config.keepAlive).toBe(true);
      expect(config.options).toBe(
        '-c search_path=s -c idle_session_timeout=0 -c statement_timeout=0'
      );
    } finally {
      await pool.end();
    }
  });
});
