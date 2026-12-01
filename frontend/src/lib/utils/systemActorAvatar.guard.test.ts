/**
 * SOURCE GUARD (owner, 2026-12-01): nothing may fall back to the initials "CA" for a Canari or
 * system-originated item. The picture is `utils/systemActor.ts` + `CanariMarkAvatar`, drawn by the
 * one `Avatar`; this fails when a second path appears.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(svelte|ts)$/.test(name) && !name.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

describe('the system actor never reaches the initials fallback', () => {
  const files = walk(join(ROOT, 'lib')).filter((f) => !f.includes('paraglide'));

  it('no initials are built from a literal "Canari" label', () => {
    const offenders = files.filter((f) =>
      /(fallbackLabel|initials)\s*[=:]\s*\{?\s*['"]Canari['"]|getInitials\(\s*['"]Canari['"]/.test(
        readFileSync(f, 'utf8')
      )
    );
    expect(offenders).toEqual([]);
  });

  it('Avatar draws the mark for the system actor, before any placeholder', () => {
    const src = readFileSync(join(ROOT, 'lib/components/shared/Avatar.svelte'), 'utf8');
    expect(src).toContain('isSystemActorId(userId)');
    expect(src.indexOf('{#if system}')).toBeGreaterThan(-1);
    expect(src.indexOf('{#if system}')).toBeLessThan(src.indexOf('<AvatarPlaceholder'));
  });

  it('the bell row draws a system actor through that Avatar, not a second component', () => {
    const src = readFileSync(
      join(ROOT, 'lib/components/notifications/NotificationRow.svelte'),
      'utf8'
    );
    expect(src).toContain('<Avatar userId={notif.actorId} fill fallbackLabel={notif.actorName} />');
  });

  it('the Android social push draws the mark only through the explicit system decision', () => {
    const kt = readFileSync(
      join(
        ROOT,
        '..',
        'src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
      ),
      'utf8'
    );
    // Behaviour is pinned by the JVM SocialPushIconTest; here only that the push reads the decision.
    expect(kt).toContain('SocialPushIcon.decide(mediaId, userId, data["iconSystem"]');
    expect(kt).toContain('SocialPushIcon.Kind.NONE -> null');
  });
});
