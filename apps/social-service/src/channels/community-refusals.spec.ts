import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COMMUNITY_REFUSAL_CODES,
  communityRefusal,
  permissionMissingRefusal,
  COMMUNITY_PERMISSION_MISSING,
} from './community-refusals';

describe('community refusals', () => {
  it('lists every code the module declares, once', () => {
    const source = readFileSync(join(__dirname, 'community-refusals.ts'), 'utf8');
    const declared = [...source.matchAll(/^export const ([A-Z_]+) = '\1';$/gm)].map((m) => m[1]);
    expect([...COMMUNITY_REFUSAL_CODES].sort()).toEqual(declared.sort());
  });

  it('builds the { code, message } body Nest serialises as the response itself', () => {
    expect(communityRefusal(COMMUNITY_PERMISSION_MISSING, 'Missing X permission')).toEqual({
      code: 'COMMUNITY_PERMISSION_MISSING',
      message: 'Missing X permission',
    });
  });

  const COVERED = ['channel.service.ts', 'community-nicknames.service.ts'];

  it('leaves no bare English sentence at the throw sites it covers', () => {
    const bare =
      /new (?:Forbidden|NotFound)Exception\(\s*'(?:Workspace not found|Channel not found|Message not found|Role not found|Member not found|Target member not found[^']*|Invalid or expired invitation\.|That user is not a member[^']*|Not a member of this (?:workspace|community)|Not allowed to (?:access|read) this channel|No access to this channel|Missing [^']*permission[^']*)'\s*\)/;
    for (const file of COVERED) {
      expect(`${file}: ${bare.test(readFileSync(join(__dirname, file), 'utf8'))}`).toBe(
        `${file}: false`
      );
    }
  });

  it('never throws one of these codes as a quoted literal: the constant is the name', () => {
    const literal = /new (?:Forbidden|NotFound)Exception\(\s*\{\s*code:\s*'([A-Z_]+)'/g;
    for (const file of COVERED) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      const quoted = [...source.matchAll(literal)].map((hit) => hit[1]);
      expect(
        quoted.filter((code) => (COMMUNITY_REFUSAL_CODES as readonly string[]).includes(code))
      ).toEqual([]);
    }
  });

  it('carries which permission is missing, as the real keys', () => {
    expect(permissionMissingRefusal('channel.manage', 'Missing X permission')).toEqual({
      code: 'COMMUNITY_PERMISSION_MISSING',
      message: 'Missing X permission',
      permissions: ['channel.manage'],
    });
    expect(permissionMissingRefusal(['channel.manage', 'member.kick'], 'm').permissions).toEqual([
      'channel.manage',
      'member.kick',
    ]);
  });
});
