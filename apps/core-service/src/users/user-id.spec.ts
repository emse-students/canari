import { BadRequestException, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertMintableUserId,
  InvalidUserIdError,
  USER_ID_INVALID,
  USER_ID_SHAPE,
  userIdRuleBroken,
} from './user-id';

const CONTRACTS = join(__dirname, '..', '..', '..', '..', 'libs', 'contracts');

describe('the user id contract', () => {
  it('is the shape the mint rule enforces', () => {
    const contract = JSON.parse(readFileSync(join(CONTRACTS, 'user-id.json'), 'utf8')) as {
      pattern: string;
    };
    expect(USER_ID_SHAPE.source).toBe(contract.pattern);
  });

  it('keeps the device id that embeds the longest user id inside both device validators', () => {
    const device = JSON.parse(readFileSync(join(CONTRACTS, 'device-id.json'), 'utf8')) as {
      pattern: string;
    };
    // `<platform>-<user>-<base36 time>-<base36 rand>`, the widest platform and generous suffixes.
    const worst = `android-${'a'.repeat(64)}-${'z'.repeat(12)}-${'z'.repeat(12)}`;
    expect(new RegExp(device.pattern).test(worst)).toBe(true);
    // social-service's alphabet (`DEVICE_ID_SHAPE`): no '.', ':' or '@' - a minted user id has none.
    expect(/^[A-Za-z0-9_-]{1,128}$/.test(worst)).toBe(true);
  });
});

/**
 * A USER ID IS PRINTABLE ASCII WITH NO ':' BY CONSTRUCTION. Every comparison downstream lowercases
 * ASCII letters only (MLS's canonical identity, `userId:deviceId`), so a non-ASCII id would compare
 * differently on two sides, and a colon would break the one-colon device identity.
 */
describe('a user id', () => {
  it.each([
    ['the identity provider hashed subject', 'a'.repeat(64)],
    ['a plain ASCII id an administrator made', 'alice-b_1_2'],
    ['the longest id the contract allows', 'a'.repeat(64)],
    ['ASCII with uppercase letters', 'Alice_B'],
  ])('is mintable: %s', (_what, id) => {
    expect(userIdRuleBroken(id)).toBeNull();
  });

  it.each([
    ['empty', ''],
    ['empty', 42],
    ['not-visible-ascii', 'Élise'],
    ['not-visible-ascii', 'line\nbreak'],
    ['not-visible-ascii', 'tab\there'],
    // No whitespace at all: the client stores a sender trimmed, so a space would name two users.
    ['not-visible-ascii', 'Alice B'],
    ['not-visible-ascii', ' alice'],
    ['not-visible-ascii', 'alice '],
    ['colon', 'alice:dev-a'],
    // Visible ASCII but outside the contract (user-id.json): '.', '@', and more than 64 characters.
    ['shape', 'alice.b'],
    ['shape', 'alice@x'],
    ['shape', 'a'.repeat(65)],
  ])('breaks the rule %s', (rule, id) => {
    expect(userIdRuleBroken(id)).toBe(rule);
  });

  it('is refused as a typed 400 naming the rule, logged at ERROR without the id', () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const logger = new Logger('test');
    let thrown: unknown;
    try {
      assertMintableUserId('Élise-secret', logger, 'oidc-callback');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(InvalidUserIdError);
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect((thrown as InvalidUserIdError).getResponse()).toMatchObject({
      code: USER_ID_INVALID,
      rule: 'not-visible-ascii',
    });
    expect(error).toHaveBeenCalledTimes(1);
    const line = String(error.mock.calls[0][0]);
    expect(line).toContain('not-visible-ascii');
    expect(line).toContain('oidc-callback');
    expect(line).not.toContain('secret');
    expect(line).not.toContain('Élise');
    error.mockRestore();
  });

  it('passes a mintable id without a word', () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    assertMintableUserId('f'.repeat(64), new Logger('test'), 'admin-create');
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
