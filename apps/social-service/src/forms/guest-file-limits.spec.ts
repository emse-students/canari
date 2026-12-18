import {
  GUEST_FILE_CLAIM_RE,
  GUEST_FILE_FORM_BYTES,
  GUEST_FILE_GLOBAL_BYTES,
  GUEST_FILE_MAX_BYTES,
  GUEST_FILE_PER_ADDRESS,
  GUEST_FILE_PER_ADDRESS_STORED,
  GUEST_FILE_PER_FORM,
  formFileOwnerSql,
  guestFileOwnerId,
  hashFileClaim,
  newFileClaim,
} from './guest-file-limits';

describe('the limits of a guest file (owner, 2026-12-17)', () => {
  // Pinned so that a change is a visible diff of this file too, the discipline of
  // `GUEST_PENDING_CEILING`: 5 MB a file, 3 unsent per address, 200 files and 400 MB per form, 2 GB.
  it('pins each of the numbers the owner accepted, and the stored bound added in review', () => {
    expect(GUEST_FILE_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(GUEST_FILE_PER_ADDRESS).toBe(3);
    // The sixth number: a reviewer's (not the owner's), bounding an upload-submit-upload loop.
    expect(GUEST_FILE_PER_ADDRESS_STORED).toBe(30);
    expect(GUEST_FILE_PER_FORM).toBe(200);
    expect(GUEST_FILE_FORM_BYTES).toBe(400 * 1024 * 1024);
    expect(GUEST_FILE_GLOBAL_BYTES).toBe(2 * 1024 * 1024 * 1024);
  });

  it('keeps the nesting of the limits: a file fits a form, a form fits the platform', () => {
    expect(GUEST_FILE_MAX_BYTES * GUEST_FILE_PER_ADDRESS).toBeLessThan(GUEST_FILE_FORM_BYTES);
    // One address cannot fill a form alone: its stored files stay under the form's.
    expect(GUEST_FILE_PER_ADDRESS_STORED).toBeLessThan(GUEST_FILE_PER_FORM);
    expect(GUEST_FILE_MAX_BYTES * GUEST_FILE_PER_ADDRESS_STORED).toBeLessThan(
      GUEST_FILE_FORM_BYTES
    );
    expect(GUEST_FILE_FORM_BYTES).toBeLessThan(GUEST_FILE_GLOBAL_BYTES);
  });
});

describe('the claim of a guest file', () => {
  it('is 128 random bits, hex, different every time, and stored only as its SHA-256', () => {
    const a = newFileClaim();
    const b = newFileClaim();
    expect(a.claim).toMatch(GUEST_FILE_CLAIM_RE);
    expect(a.claim).not.toBe(b.claim);
    expect(a.claimHash).toBe(hashFileClaim(a.claim));
    expect(a.claimHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.claimHash).not.toContain(a.claim);
  });

  it('accepts only 32 lower-case hex characters back', () => {
    for (const bad of ['', 'x'.repeat(32), 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33)]) {
      expect(GUEST_FILE_CLAIM_RE.test(bad)).toBe(false);
    }
  });
});

describe('the owner a guest file is stored under', () => {
  it('is derived from the form, in JS and in SQL alike', () => {
    expect(guestFileOwnerId('f1')).toBe('guest-form:f1');
    expect(formFileOwnerSql()).toBe(`COALESCE("uploaderId", 'guest-form:' || "formId")`);
    expect(formFileOwnerSql('ff.')).toBe(`COALESCE(ff."uploaderId", 'guest-form:' || ff."formId")`);
  });
});
