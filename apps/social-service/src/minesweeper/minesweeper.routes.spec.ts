/**
 * THE ROUTES OF THE MINESWEEPER CONTROLLER (2026-12-21): the unprofiled `GET /minesweeper/stats`
 * read, kept for builds up to 1.11.1, went with the `minClientVersion` 1.12.0 raise. Its figures
 * are the player's own profile now (`users/:userId/profile`), and the service's `stats` stays for
 * that profile - only the route is gone.
 */
import 'reflect-metadata';
import { MinesweeperController } from './minesweeper.controller';

const GET_METHOD = 0;

/** The `GET` paths the controller maps, read from the decorators' own metadata. */
function getPaths(): string[] {
  const proto = MinesweeperController.prototype as unknown as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .map((name) => proto[name])
    .filter((fn): fn is (...args: never[]) => unknown => typeof fn === 'function')
    .filter((fn) => Reflect.getMetadata('method', fn) === GET_METHOD)
    .map((fn) => String(Reflect.getMetadata('path', fn)));
}

describe('MinesweeperController routes', () => {
  it('maps no GET stats route any more, and still maps the player profile', () => {
    const paths = getPaths();
    expect(paths).toContain('users/:userId/profile');
    expect(paths).not.toContain('stats');
  });
});
