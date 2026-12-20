/**
 * JEST RUNS THIS SERVICE IN UTC, WHATEVER THE MACHINE'S ZONE.
 *
 * Production runs this process and PostgreSQL in UTC, and TypeORM's `@CreateDateColumn()` makes a
 * bare `timestamp` that node-pg reads in the PROCESS zone. A PostgreSQL integration spec run in
 * another zone reads a `now()`-dated row an offset away from a `new Date()` (exactly an hour on a
 * Europe/Paris workstation) while passing in CI, which is UTC. A declared copy of
 * `chat-delivery-service/jest-utc.cjs`.
 *
 * A global setup runs in jest's parent process before any worker is forked, and every worker
 * inherits its environment. `.cjs`, so the `ts-jest` transform leaves it alone.
 */
module.exports = async () => {
  process.env.TZ = 'UTC';
};
