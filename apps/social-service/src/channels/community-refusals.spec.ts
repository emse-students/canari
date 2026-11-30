import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COMMUNITY_REFUSAL_CODES,
  communityRefusal,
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

  it('leaves no bare English sentence at the channel service throw sites it covers', () => {
    const source = readFileSync(join(__dirname, 'channel.service.ts'), 'utf8');
    const bare =
      /new (?:Forbidden|NotFound)Exception\(\s*'(?:Workspace not found|Channel not found|Message not found|Role not found|Not a member of this (?:workspace|community)|Not allowed to (?:access|read) this channel|No access to this channel|Missing [^']*permission[^']*)'\s*\)/;
    expect(bare.test(source)).toBe(false);
  });
});
