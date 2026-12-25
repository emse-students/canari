/// <reference types="jest" />

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHONE_ADMISSION_REFUSALS } from './push.controller';

/**
 * THE SERVER'S ALLOWLIST AND THE PHONE'S LIST ARE ONE LIST, AND THE ANDROID WIRING IS WHAT THE REPORT
 * RELIES ON. Kotlin cannot be compiled here, so the two halves are read as source and asserted
 * against the server: a token added on one side only is a refusal the phone reports and the server
 * answers 400 to (or the reverse), found by hand, a day late.
 */
const ANDROID = join(
  __dirname,
  '../../../../frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari'
);
const answer = readFileSync(join(ANDROID, 'push/BackgroundWelcomeAnswer.kt'), 'utf8');
const service = readFileSync(join(ANDROID, 'CanariFirebaseMessagingService.kt'), 'utf8');

/** The tokens of `val REPORTED_REFUSALS = setOf(...)`, a literal or a `Refusal.NAME.token`. */
function kotlinReportedRefusals(): string[] {
  const block = /val REPORTED_REFUSALS = setOf\(([\s\S]*?)\n    \)/.exec(answer);
  if (!block) throw new Error('REPORTED_REFUSALS not found in BackgroundWelcomeAnswer.kt');
  const tokens: string[] = [];
  for (const m of block[1].matchAll(/"([^"]+)"|Refusal\.([A-Z_]+)\.token/g)) {
    if (m[1]) tokens.push(m[1]);
    else {
      const e = new RegExp(`\\b${m[2]}\\("([^"]+)"\\)`).exec(answer);
      if (!e) throw new Error(`Refusal.${m[2]} has no token in BackgroundWelcomeAnswer.kt`);
      tokens.push(e[1]);
    }
  }
  return tokens;
}

describe('mls/push/admission-refused - the server allowlist and the Android list', () => {
  it('are the same set of tokens', () => {
    const kotlin = kotlinReportedRefusals();
    expect(kotlin.length).toBeGreaterThan(0);
    expect([...kotlin].sort()).toEqual([...PHONE_ADMISSION_REFUSALS].sort());
  });
});

describe('the Android wiring of the report (source shape)', () => {
  it('assigns refusalToReport from commitRefusalToReport(outcome)', () => {
    expect(service).toMatch(
      /BackgroundWelcomeAnswer\.commitRefusalToReport\(outcome\)\?\.let \{ refusalToReport = it \}/
    );
  });

  it('assigns refusalToReport for a prepare refusal too', () => {
    expect(service).toMatch(/refusalToReport = reason/);
  });

  it('gets the release Boolean of releaseAddLock from the response BODY, not the HTTP code alone', () => {
    const fn = /private fun releaseAddLock\([^)]*\): Boolean \{([\s\S]*?)\n    \}\n/.exec(service);
    expect(fn).not.toBeNull();
    const body = fn![1];
    // The server answers 200 `{released:false}` when the token no longer matches.
    expect(body).toMatch(
      /val ok = code in 200\.\.299 && BackgroundWelcomeAnswer\.releaseTookEffect\(/
    );
    expect(body).toMatch(/conn\.inputStream/);
    expect(body).toMatch(/already lapsed/);
    expect(body).toMatch(/\bok\n\s+\} finally/);
    expect(body).toMatch(/catch \(e: Exception\) \{[\s\S]*?\bfalse\n/);
    expect(answer).toMatch(/optBoolean\("released", false\)/);
  });

  it('reports only through releaseThenReport, after the release', () => {
    expect(service).toMatch(/BackgroundWelcomeAnswer\.releaseThenReport\(/);
    expect(service).not.toMatch(
      /\n\s+reportAdmissionRefused\(ctx, secret, groupId, requesterUserId/
    );
  });
});
