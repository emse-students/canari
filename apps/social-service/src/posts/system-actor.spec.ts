import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SYSTEM_ACTOR_ID, SYSTEM_ACTOR_NAME } from './system-actor';
import { pushIconOf } from './post-notifications.service';
import { pushContentData, formOpenContent } from '../push/push-content';

const SRC = join(__dirname, '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

describe('the system actor', () => {
  it('is one module: no file re-declares the id or the name', () => {
    const offenders = walk(SRC).filter(
      (f) =>
        !f.endsWith(join('posts', 'system-actor.ts')) &&
        /(const|let)\s+SYSTEM_ACTOR_(ID|NAME)\s*=/.test(readFileSync(f, 'utf8'))
    );
    expect(offenders).toEqual([]);
  });

  it('every writer naming the platform as actor also names its id, never an empty one', () => {
    // A row whose actor NAME is "Canari" with an empty or literal actor id draws the initials "CA".
    const offenders = walk(SRC).filter((f) => {
      const src = readFileSync(f, 'utf8');
      if (!src.includes('actorName: SYSTEM_ACTOR_NAME')) return false;
      // Each occurrence: the id is named in the 120 characters around it (the line above, or the
      // same object literal), and it is never an empty or literal id.
      return [...src.matchAll(/actorName: SYSTEM_ACTOR_NAME/g)].some((m) => {
        const around = src.slice(Math.max(0, m.index - 120), m.index + 80);
        return !around.includes('SYSTEM_ACTOR_ID') || /actorId:\s*(''|"")/.test(around);
      });
    });
    expect(offenders).toEqual([]);
  });

  it('no writer spells the id as a literal', () => {
    const offenders = walk(SRC).filter(
      (f) =>
        !f.endsWith(join('posts', 'system-actor.ts')) &&
        /actorId:\s*'system'/.test(readFileSync(f, 'utf8'))
    );
    expect(offenders).toEqual([]);
  });
});

describe('the push picture of the system actor', () => {
  it('is the Canari mark, for the system actor ONLY', () => {
    expect(pushIconOf({ actorId: SYSTEM_ACTOR_ID })).toEqual({ kind: 'system' });
    // An anonymous actor, and an association with no logo, stay pictureless: not Canari's face.
    expect(pushIconOf({ actorId: '' })).toBeUndefined();
    expect(pushIconOf({ actorId: SYSTEM_ACTOR_ID, associationId: 'a1' })).toBeUndefined();
    expect(pushIconOf({ actorId: 'u1', associationId: 'a1' })).toBeUndefined();
  });

  it('travels as iconSystem=1 and as no other key, and is absent for everyone else', () => {
    const data = pushContentData({ ...formOpenContent(), icon: { kind: 'system' } });
    expect(data.iconSystem).toBe('1');
    expect(data).not.toHaveProperty('iconUserId');
    expect(data).not.toHaveProperty('iconMediaId');
    expect(pushContentData(formOpenContent())).not.toHaveProperty('iconSystem');
    expect(
      pushContentData({ ...formOpenContent(), icon: { kind: 'user', userId: 'u1' } })
    ).not.toHaveProperty('iconSystem');
  });

  it('names the platform "Canari"', () => {
    expect(SYSTEM_ACTOR_NAME).toBe('Canari');
  });
});
