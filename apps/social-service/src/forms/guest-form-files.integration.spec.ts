/**
 * A GUEST'S FILE ON A PUBLIC FORM, against a REAL PostgreSQL - migration 223 (owner, 2026-12-17,
 * docs/wiki/decisions/2026-12-17/a-guests-file-on-a-public-form-the-abuse-design.md).
 *
 * What the unit specs cannot show is what PostgreSQL does with twelve uploads at the same instant:
 * each of the three limits (3 per address, 200 files / 400 MB per form, 2 GB overall) must refuse at
 * EXACTLY its value under that race, because the count and the insert share one advisory lock. Also
 * here: the claim (a file id alone, or a wrong secret, attaches nothing), the purge of an unsent
 * guest file under its synthetic media owner, and the one-identity CHECK of the migration.
 *
 * Only the media service is faked: an in-memory store applying ITS allowlist, the owner read from the
 * multipart body exactly as the real route reads it.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- guest-form-files.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { of, throwError } from 'rxjs';
import {
  BadRequestException,
  GoneException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { FormFile } from './entities/form-file.entity';
import { FormFilesService, type FileBlobOutcome } from './form-files.service';
import { FormFileRetentionScheduler } from './form-file-retention.scheduler';
import {
  GUEST_FILE_FORM_BYTES,
  GUEST_FILE_FORM_QUOTA,
  GUEST_FILE_GLOBAL_BYTES,
  GUEST_FILE_GLOBAL_QUOTA,
  GUEST_FILE_LIMIT,
  GUEST_FILE_MAX_BYTES,
  GUEST_FILE_PER_ADDRESS,
  GUEST_FILE_PER_ADDRESS_STORED,
  GUEST_FILE_PER_FORM,
  guestFileOwnerId,
  hashFileClaim,
  newFileClaim,
} from './guest-file-limits';
import { guestVisitorKey } from './guest-visitor';
import { ERASURE_STATEMENTS } from '../internal/account-erasure';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

const PDF = Buffer.from('%PDF-1.7\n%%EOF\n');
const FORM_A = '00000000-0000-4000-8000-00000000f0a1';
const FORM_B = '00000000-0000-4000-8000-00000000f0b2';
const ITEMS = [
  { id: 'q_cv', label: 'CV', type: 'file', required: true },
  { id: 'q_name', label: 'Nom', type: 'short_text' },
];
const MIB = 1024 * 1024;

/** A refusal's `code`, or null for anything that is not a coded HttpException. */
const codeOf = (e: unknown): string | null => {
  const body = e instanceof HttpException ? (e.getResponse() as { code?: string }) : null;
  return body?.code ?? null;
};

maybe('a guest file against PostgreSQL (migration 223)', () => {
  const schema = `guest_files_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let files: FormFilesService;
  let scheduler: FormFileRetentionScheduler;
  /** Blob id -> the owner it was stored under (read from the multipart body, as the real route does). */
  const blobs = new Map<string, string>();
  /** What the faked media service reports as stored: a PDF's own size, or a chosen one. */
  let storedSize = PDF.length;
  /** The form served to the service; changed by the tests that refuse a form. */
  let served: Record<string, unknown>;
  const purgeCalls: Array<Array<{ mediaId: string; ownerId: string }>> = [];
  const http = {
    post: jest.fn((url: string, body: any) => {
      if (url.endsWith('media/internal/form-file')) {
        const mediaId = randomUUID();
        const text = (body.getBuffer() as Buffer).toString('latin1');
        const owner = /name="ownerId"\r\n\r\n([^\r]+)/.exec(text)?.[1] ?? '';
        blobs.set(mediaId, owner);
        return of({ data: { mediaId, sizeBytes: storedSize } });
      }
      purgeCalls.push(body.items);
      const results: Record<string, FileBlobOutcome> = {};
      for (const { mediaId, ownerId } of body.items as { mediaId: string; ownerId: string }[]) {
        const owner = blobs.get(mediaId);
        if (owner === undefined) results[mediaId] = 'absent';
        else if (owner !== ownerId) results[mediaId] = 'refused';
        else {
          blobs.delete(mediaId);
          results[mediaId] = 'deleted';
        }
      }
      return of({ data: { results } });
    }),
    get: jest.fn(() => of({ data: PDF })),
  };

  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);
  const address = (n: number) => `203.0.113.${n}`;
  const guestFile = (buffer: Buffer = PDF, name = 'cv.pdf') => ({
    buffer,
    size: buffer.length,
    originalname: name,
  });
  const upload = (n: number, formId = FORM_A) =>
    files.uploadGuest(formId, 'q_cv', guestFile(), address(n));

  /** Settles twelve uploads at once into what each answered. */
  async function race(addresses: number[], formId = FORM_A) {
    const outcomes = await Promise.allSettled(addresses.map((n) => upload(n, formId)));
    const ok = outcomes.filter((o) => o.status === 'fulfilled').length;
    const refusals = outcomes
      .filter((o): o is PromiseRejectedResult => o.status === 'rejected')
      .map((o) => o.reason);
    return { ok, refusals };
  }

  /** Unsent guest rows seeded straight in, so a limit is reached without sending thousands of files. */
  async function seed(opts: {
    formId: string;
    rows: number;
    bytes: number;
    visitor?: string;
    ageHours?: number;
    attachedTo?: string;
  }): Promise<void> {
    await q(
      `INSERT INTO form_files (id, "formId", "itemId", "uploaderId", "claimHash", "guestVisitorKey",
         "contentType", "fileName", "sizeBytes", "submissionId", "attachedAt", "createdAt")
       SELECT gen_random_uuid(), $1, 'q_cv', NULL, md5(random()::text),
              COALESCE($4, 'seed-' || n),
              'application/pdf', 'cv.pdf', $3, $6::uuid,
              CASE WHEN $6::uuid IS NULL THEN NULL ELSE NOW() - make_interval(hours => $5::int) END,
              NOW() - make_interval(hours => $5::int)
         FROM generate_series(1, $2) AS n`,
      [
        opts.formId,
        opts.rows,
        opts.bytes,
        opts.visitor ?? null,
        opts.ageHours ?? 0,
        opts.attachedTo ?? null,
      ]
    );
  }

  const count = async (formId?: string): Promise<number> =>
    (
      (await q(
        `SELECT count(*)::int AS n FROM form_files WHERE "claimHash" IS NOT NULL AND ($1::uuid IS NULL OR "formId" = $1)`,
        [formId ?? null]
      )) as Array<{ n: number }>
    )[0].n;

  async function submission(): Promise<{ id: string; createdAt: Date }> {
    const id = randomUUID();
    const createdAt = new Date();
    await q(`INSERT INTO submissions (id, "createdAt") VALUES ($1, $2)`, [id, createdAt]);
    return { id, createdAt };
  }

  const attachGuest = (sub: { id: string; createdAt: Date }, fileId: string, claim: unknown) =>
    ds.transaction((m) =>
      files.attachGuest(m, sub, FORM_A, [
        { itemId: 'q_cv', fileId, claim: claim as string | undefined },
      ])
    );

  beforeAll(async () => {
    process.env.INTERNAL_SECRET = 'guest-files-it-secret';
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [FormFile],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    await q(`
      CREATE TABLE forms (id uuid PRIMARY KEY, items jsonb NOT NULL DEFAULT '[]');
      CREATE TABLE submissions (id uuid PRIMARY KEY, "createdAt" timestamptz NOT NULL DEFAULT now());
    `);
    await q(migration('085_form_files.sql'));
    // 223 applied TWICE: the deploy re-runs every migration.
    await q(migration('223_guest_form_files.sql'));
    await q(migration('223_guest_form_files.sql'));
    await q(`INSERT INTO forms (id, items) VALUES ($1, $3), ($2, $3)`, [
      FORM_A,
      FORM_B,
      JSON.stringify(ITEMS),
    ]);
    const formRepo: any = {
      findOne: ({ where }: { where: { id: string } }) =>
        Promise.resolve({ ...served, id: where.id }),
    };
    files = new FormFilesService(ds.getRepository(FormFile), formRepo, http as any);
    scheduler = new FormFileRetentionScheduler(ds.getRepository(FormFile), files);
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  beforeEach(async () => {
    await q(`DELETE FROM form_files`);
    await q(`DELETE FROM submissions`);
    blobs.clear();
    purgeCalls.length = 0;
    http.post.mockClear();
    storedSize = PDF.length;
    served = {
      items: ITEMS,
      isPublic: true,
      anonymous: false,
      opensAt: null,
      closedAt: null,
      deletedAt: null,
    };
  });

  describe('the migration', () => {
    const insert = (uploaderId: string | null, claimHash: string | null, key: string | null) =>
      q(
        `INSERT INTO form_files (id, "formId", "itemId", "uploaderId", "claimHash", "guestVisitorKey",
           "contentType", "fileName", "sizeBytes") VALUES ($1, $2, 'q_cv', $3, $4, $5, 'application/pdf', 'a.pdf', 1)`,
        [randomUUID(), FORM_A, uploaderId, claimHash, key]
      );

    it('holds exactly ONE identity per row: a member, or a guest with a claim', async () => {
      await insert('alice', null, null);
      await insert(null, 'hash', 'key');
      await insert(null, 'hash', null);
      await expect(insert('alice', 'hash', null)).rejects.toThrow(/form_files_one_identity/);
      await expect(insert('alice', null, 'key')).rejects.toThrow(/form_files_one_identity/);
      await expect(insert(null, null, null)).rejects.toThrow(/form_files_one_identity/);
    });
  });

  describe('what a guest upload is refused on', () => {
    it('stores a PDF as the guest-owned form-file and answers the claim ONCE', async () => {
      const out = await upload(1);
      expect(out.claim).toMatch(/^[0-9a-f]{32}$/);
      expect(blobs.get(out.fileId)).toBe(guestFileOwnerId(FORM_A));
      const [row] = await q(`SELECT * FROM form_files WHERE id = $1`, [out.fileId]);
      expect(row.uploaderId).toBeNull();
      expect(row.claimHash).toBe(hashFileClaim(out.claim));
      expect(JSON.stringify(row)).not.toContain(out.claim);
      expect(row.guestVisitorKey).toBe(guestVisitorKey(FORM_A, address(1)));
      expect(JSON.stringify(row)).not.toContain(address(1));
    });

    it('refuses a form that is not public with a 404 - it does not say the id exists', async () => {
      served.isPublic = false;
      await expect(upload(1)).rejects.toThrow(NotFoundException);
      expect(await count()).toBe(0);
    });

    it('refuses an anonymous form: a file would name its sender', async () => {
      served.anonymous = true;
      await expect(upload(1)).rejects.toThrow(/anonymous/);
      expect(await count()).toBe(0);
    });

    it('refuses a question that is not a file question, and a form that is closed', async () => {
      await expect(files.uploadGuest(FORM_A, 'q_name', guestFile(), address(1))).rejects.toThrow(
        BadRequestException
      );
      served.closedAt = new Date(Date.now() - 60_000);
      await expect(upload(1)).rejects.toThrow(/closed/);
      expect(await count()).toBe(0);
    });

    // The cap is 5 MB, not the member's 8 MiB. Control: GUEST_FILE_MAX_BYTES raised to 8 MiB -> fails.
    it('refuses 5 MB + 1 before anything is stored, and takes 5 MB exactly', async () => {
      const over = Buffer.concat([PDF, Buffer.alloc(GUEST_FILE_MAX_BYTES + 1 - PDF.length)]);
      await expect(files.uploadGuest(FORM_A, 'q_cv', guestFile(over), address(1))).rejects.toThrow(
        /at most/
      );
      expect(blobs.size).toBe(0);
      const exact = Buffer.concat([PDF, Buffer.alloc(GUEST_FILE_MAX_BYTES - PDF.length)]);
      await files.uploadGuest(FORM_A, 'q_cv', guestFile(exact), address(1));
      expect(blobs.size).toBe(1);
    });

    // The type is read from the BYTES: an executable or a page renamed .pdf has no signature.
    it.each([
      ['an executable renamed .pdf', Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1'), 'cv.pdf'],
      ['an HTML page renamed .png', Buffer.from('<html><script>1</script></html>'), 'cv.png'],
      ['an empty-looking text file', Buffer.from('hello'), 'cv.pdf'],
    ])('refuses %s: not stored, no row', async (_name, bytes, fileName) => {
      await expect(
        files.uploadGuest(FORM_A, 'q_cv', guestFile(bytes, fileName), address(1))
      ).rejects.toThrow(/PDF, JPEG, PNG or WebP/);
      expect(blobs.size).toBe(0);
      expect(await count()).toBe(0);
    });
  });

  describe('the three limits, at exactly their value, under twelve parallel uploads', () => {
    // Control for each: the lock removed (or the check read outside the transaction) lets more than
    // the limit through, and the equality below fails.
    it(`per address: ${GUEST_FILE_PER_ADDRESS} unsent files and not one more`, async () => {
      const { ok, refusals } = await race(Array(12).fill(1));
      expect(ok).toBe(GUEST_FILE_PER_ADDRESS);
      expect(refusals).toHaveLength(12 - GUEST_FILE_PER_ADDRESS);
      for (const r of refusals) {
        expect(r).toBeInstanceOf(HttpException);
        expect((r as HttpException).getStatus()).toBe(429);
        expect(codeOf(r)).toBe(GUEST_FILE_LIMIT);
      }
      expect(await count(FORM_A)).toBe(GUEST_FILE_PER_ADDRESS);
      // A refused upload takes its blob back: only the three kept ones are in the store.
      expect(blobs.size).toBe(GUEST_FILE_PER_ADDRESS);
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: a visitor holds 3 unsent and \d+ stored files on form=[0-9a-f]{8}$/,
        {
          min: 9,
          max: 18,
        }
      );
      takeLogged(
        'warn',
        /^\[FORM_FILES\] [0-9a-f-]{36} lost the race for the last pending slot - taken back$/,
        {
          min: 0,
          max: 9,
        }
      );
    });

    it('per address: the limit is per form and per address, not global', async () => {
      for (let i = 0; i < GUEST_FILE_PER_ADDRESS; i++) await upload(1);
      // Another address on the same form, and the same address on another form, are not at it.
      await upload(2);
      await upload(1, FORM_B);
      await expect(upload(1)).rejects.toThrow(HttpException);
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: a visitor holds 3 unsent and \d+ stored files on form=[0-9a-f]{8}$/
      );
    });

    it('per address: a sent file frees its unsent slot, not its stored one', async () => {
      const first = await upload(1);
      await upload(1);
      await upload(1);
      await expect(upload(1)).rejects.toThrow(HttpException);
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: a visitor holds 3 unsent and \d+ stored files on form=[0-9a-f]{8}$/
      );
      await attachGuest(await submission(), first.fileId, first.claim);
      await upload(1);
      expect(await count(FORM_A)).toBe(4);
    });

    // THE LOOP (review of #5025): a file leaves the unsent state at submit and lives its retention
    // after it, so a limit that counted unsent rows only let ONE address upload three, submit, and
    // repeat for gigabytes. Control: the stored count reverted to unsent rows -> the 31st goes through.
    it(`per address: upload, submit, upload again - ${GUEST_FILE_PER_ADDRESS_STORED} STORED files and not one more`, async () => {
      for (let i = 0; i < GUEST_FILE_PER_ADDRESS_STORED; i++) {
        const out = await upload(1);
        await attachGuest(await submission(), out.fileId, out.claim);
      }
      await expect(upload(1)).rejects.toThrow(HttpException);
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: a visitor holds 0 unsent and 30 stored files on form=[0-9a-f]{8}$/
      );
      // Another address is not at it; the purge of a stored file frees its place.
      await upload(2);
      await q(
        `UPDATE form_files SET "purgedAt" = NOW(), "guestVisitorKey" = NULL
          WHERE "guestVisitorKey" = $1 AND "submissionId" IS NOT NULL`,
        [guestVisitorKey(FORM_A, address(1))]
      );
      await upload(1);
    });

    it(`per form: ${GUEST_FILE_PER_FORM} unsent files and not one more`, async () => {
      await seed({ formId: FORM_A, rows: GUEST_FILE_PER_FORM - 1, bytes: 10 });
      const { ok, refusals } = await race([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      expect(ok).toBe(1);
      expect(refusals.map(codeOf)).toEqual(Array(11).fill(GUEST_FILE_FORM_QUOTA));
      expect(await count(FORM_A)).toBe(GUEST_FILE_PER_FORM);
      // ... and exactly AT the value, nothing is taken.
      await expect(upload(20)).rejects.toThrow(HttpException);
      // Another form is not touched by this one's wall.
      await upload(1, FORM_B);
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: form=[0-9a-f]{8} stores 200 guest files, \d+ B$/,
        {
          min: 12,
          max: 23,
        }
      );
      takeLogged(
        'warn',
        /^\[FORM_FILES\] [0-9a-f-]{36} lost the race for the last pending slot - taken back$/,
        {
          min: 0,
          max: 11,
        }
      );
    });

    it(`per form: ${GUEST_FILE_FORM_BYTES / MIB} MB and not one byte more`, async () => {
      storedSize = 5 * MIB;
      // Room for exactly one more 5 MiB file.
      await seed({ formId: FORM_A, rows: 1, bytes: GUEST_FILE_FORM_BYTES - 5 * MIB });
      const { ok, refusals } = await race([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      expect(ok).toBe(1);
      expect(refusals.map(codeOf)).toEqual(Array(11).fill(GUEST_FILE_FORM_QUOTA));
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: form=[0-9a-f]{8} stores \d+ guest files, \d+ B$/,
        {
          min: 11,
          max: 22,
        }
      );
      takeLogged(
        'warn',
        /^\[FORM_FILES\] [0-9a-f-]{36} lost the race for the last pending slot - taken back$/,
        {
          min: 0,
          max: 11,
        }
      );
    });

    it('per form: one byte short of room refuses everybody', async () => {
      storedSize = 5 * MIB;
      await seed({ formId: FORM_A, rows: 1, bytes: GUEST_FILE_FORM_BYTES - 5 * MIB + 1 });
      const { ok, refusals } = await race([1, 2, 3, 4]);
      expect(ok).toBe(0);
      expect(refusals.map(codeOf)).toEqual(Array(4).fill(GUEST_FILE_FORM_QUOTA));
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: form=[0-9a-f]{8} stores \d+ guest files, \d+ B$/,
        4
      );
      takeLogged(
        'warn',
        /^\[FORM_FILES\] [0-9a-f-]{36} lost the race for the last pending slot - taken back$/,
        { min: 0, max: 4 }
      );
    });

    it(`global: ${GUEST_FILE_GLOBAL_BYTES / (1024 * MIB)} GB and not one byte more, logged at ERROR with totals only`, async () => {
      storedSize = 5 * MIB;
      // Spread over forms that are not this one, so only the GLOBAL total can refuse.
      const rowsPerForm = 79;
      const others = Array.from({ length: 5 }, () => randomUUID());
      for (const formId of others) await seed({ formId, rows: rowsPerForm, bytes: 5 * MIB });
      // 5 x 79 x 5 MiB = 1975 MiB; top up to leave room for exactly one 5 MiB file.
      const gap = GUEST_FILE_GLOBAL_BYTES - 5 * MIB - 5 * rowsPerForm * 5 * MIB;
      await seed({ formId: randomUUID(), rows: 1, bytes: gap });
      const { ok, refusals } = await race([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      expect(ok).toBe(1);
      expect(refusals.map(codeOf)).toEqual(Array(11).fill(GUEST_FILE_GLOBAL_QUOTA));
      for (const r of refusals) expect((r as HttpException).getStatus()).toBe(503);
      // The line carries the totals and NOTHING that names a visitor or a form.
      takeLogged(
        'error',
        /^\[FORM_FILES\] guest file quota reached: \d+ B stored of 2147483648 B, incoming \d+ B$/,
        { min: 11, max: 22 }
      );
    });

    // A sent file is still disk in use until its retention purge. Control: the form and global counts
    // restricted to unsent rows again -> each of the three below lets the next upload through.
    it('per form: SENT files count against the 200 files and the 400 MB, until purged', async () => {
      const sub = await submission();
      await seed({ formId: FORM_A, rows: GUEST_FILE_PER_FORM - 1, bytes: 10, attachedTo: sub.id });
      await upload(1);
      await expect(upload(2)).rejects.toMatchObject({ status: 429 });
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: form=[0-9a-f]{8} stores 200 guest files, \d+ B$/
      );
      await q(`DELETE FROM form_files`);
      storedSize = 5 * MIB;
      await seed({
        formId: FORM_A,
        rows: 1,
        bytes: GUEST_FILE_FORM_BYTES - 5 * MIB + 1,
        attachedTo: sub.id,
      });
      await expect(upload(3)).rejects.toMatchObject({ status: 429 });
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: form=[0-9a-f]{8} stores \d+ guest files, \d+ B$/
      );
      // The byte quota is judged on the stored size, which the pre-check (the received size) may miss.
      takeLogged(
        'warn',
        /^\[FORM_FILES\] [0-9a-f-]{36} lost the race for the last pending slot - taken back$/,
        {
          min: 0,
          max: 1,
        }
      );
      // Purged (blob gone): the place is free again.
      await q(`UPDATE form_files SET "purgedAt" = NOW()`);
      await upload(3);
    });

    it('global: SENT files count against the 2 GB', async () => {
      storedSize = 5 * MIB;
      const sub = await submission();
      const rowsPerForm = 79;
      for (let i = 0; i < 5; i++) {
        await seed({ formId: randomUUID(), rows: rowsPerForm, bytes: 5 * MIB, attachedTo: sub.id });
      }
      const gap = GUEST_FILE_GLOBAL_BYTES - 5 * MIB - 5 * rowsPerForm * 5 * MIB;
      await seed({ formId: randomUUID(), rows: 1, bytes: gap + 1, attachedTo: sub.id });
      await expect(upload(1)).rejects.toMatchObject({ status: 503 });
      takeLogged(
        'error',
        /^\[FORM_FILES\] guest file quota reached: \d+ B stored of 2147483648 B, incoming \d+ B$/
      );
    });

    it('refuses a flood BEFORE storing a blob when a quota is already full', async () => {
      await seed({ formId: FORM_A, rows: GUEST_FILE_PER_FORM, bytes: 10 });
      const before = blobs.size;
      await expect(upload(1)).rejects.toMatchObject({ status: 429 });
      expect(blobs.size).toBe(before);
      expect(http.post).not.toHaveBeenCalled();
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest upload refused: form=[0-9a-f]{8} stores 200 guest files, \d+ B$/
      );
    });
  });

  describe('the claim at submit', () => {
    it('attaches a file to the answer that quotes its claim, keeping the visitor key while it is stored', async () => {
      const out = await upload(1);
      const sub = await submission();
      await attachGuest(sub, out.fileId, out.claim);
      const [row] = await q(`SELECT * FROM form_files WHERE id = $1`, [out.fileId]);
      expect(row.submissionId).toBe(sub.id);
      expect(row.attachedAt).not.toBeNull();
      expect(row.guestVisitorKey).toBe(guestVisitorKey(FORM_A, address(1)));
      expect(row.claimHash).toBe(hashFileClaim(out.claim));
    });

    // Control: the `"claimHash" = $6` conjunct removed from the UPDATE -> every row below attaches.
    it.each([
      ['a wrong claim', () => newFileClaim().claim],
      ['no claim', () => undefined],
      ['a claim that is not a string', () => ({ $ne: 1 })],
      ['a claim of the wrong shape', () => 'x'.repeat(40)],
    ])('attaches nothing for %s', async (_name, claimOf) => {
      const out = await upload(1);
      await expect(attachGuest(await submission(), out.fileId, claimOf())).rejects.toThrow(
        BadRequestException
      );
      const [row] = await q(`SELECT "submissionId" FROM form_files WHERE id = $1`, [out.fileId]);
      expect(row.submissionId).toBeNull();
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest submit refused: file [0-9a-f-]{36} is not claimable for item=q_cv of form=[0-9a-f]{8} \(wrong or missing claim, or expired\)$/
      );
    });

    it("refuses another guest's file id quoted with one's own claim", async () => {
      const mine = await upload(1);
      const theirs = await upload(2);
      await expect(attachGuest(await submission(), theirs.fileId, mine.claim)).rejects.toThrow(
        BadRequestException
      );
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest submit refused: file [0-9a-f-]{36} is not claimable/
      );
    });

    it("never attaches a member's file, whatever claim is quoted", async () => {
      const id = randomUUID();
      await q(
        `INSERT INTO form_files (id, "formId", "itemId", "uploaderId", "contentType", "fileName", "sizeBytes")
         VALUES ($1, $2, 'q_cv', 'alice', 'application/pdf', 'cv.pdf', 10)`,
        [id, FORM_A]
      );
      await expect(attachGuest(await submission(), id, newFileClaim().claim)).rejects.toThrow(
        BadRequestException
      );
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest submit refused: file [0-9a-f-]{36} is not claimable/
      );
    });

    it('lets ONE answer claim a file: a second answer with the right claim is refused', async () => {
      const out = await upload(1);
      const first = await submission();
      await attachGuest(first, out.fileId, out.claim);
      await expect(attachGuest(await submission(), out.fileId, out.claim)).rejects.toThrow(
        BadRequestException
      );
      const [row] = await q(`SELECT "submissionId" FROM form_files WHERE id = $1`, [out.fileId]);
      expect(row.submissionId).toBe(first.id);
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest submit refused: file [0-9a-f-]{36} is not claimable/
      );
    });

    it('refuses a file past the one-day window, and one uploaded for another question', async () => {
      const out = await upload(1);
      await q(`UPDATE form_files SET "createdAt" = NOW() - interval '25 hours' WHERE id = $1`, [
        out.fileId,
      ]);
      await expect(attachGuest(await submission(), out.fileId, out.claim)).rejects.toThrow(
        BadRequestException
      );
      const other = await upload(2);
      await expect(
        ds.transaction(async (m) =>
          files.attachGuest(m, await submission(), FORM_A, [
            { itemId: 'q_other', fileId: other.fileId, claim: other.claim },
          ])
        )
      ).rejects.toThrow(BadRequestException);
      takeLogged(
        'warn',
        /^\[FORM_FILES\] guest submit refused: file [0-9a-f-]{36} is not claimable/,
        2
      );
    });
  });

  describe('the manager download of a file the media service no longer holds', () => {
    // The row is marked purged because the blob is gone, and the visitor key goes with it: the
    // address hash must never outlive the file. Control: `guestVisitorKey: null` removed -> fails.
    it('marks the row purged AND clears the address hash', async () => {
      const out = await upload(1);
      await attachGuest(await submission(), out.fileId, out.claim);
      http.get.mockImplementationOnce(() => throwError(() => ({ response: { status: 404 } })));

      await expect(files.download(FORM_A, out.fileId)).rejects.toThrow(GoneException);

      const [row] = await q(`SELECT "purgedAt", "guestVisitorKey" FROM form_files WHERE id = $1`, [
        out.fileId,
      ]);
      expect(row.purgedAt).not.toBeNull();
      expect(row.guestVisitorKey).toBeNull();
      takeLogged(
        'warn',
        /^\[FORM_FILES\] file [0-9a-f-]{36} of form [0-9a-f]{8} is gone from the media service \(404\) - marked purged$/
      );
    });
  });

  describe('an account erasure', () => {
    // The map's own statement for `form_files`, run as written: a guest's row has no uploader, so it
    // is never an account's to delete, and a member's file still goes. Control: the statement widened
    // to `"uploaderId" IS NOT DISTINCT FROM $1` or to the form -> the guest row below goes too.
    it("deletes the member's files and leaves a guest's, which names nobody", async () => {
      const out = await upload(1);
      const member = randomUUID();
      await q(
        `INSERT INTO form_files (id, "formId", "itemId", "uploaderId", "contentType", "fileName", "sizeBytes")
         VALUES ($1, $2, 'q_cv', 'alice', 'application/pdf', 'cv.pdf', 10)`,
        [member, FORM_A]
      );
      const statement = ERASURE_STATEMENTS.find((st) => st.label === 'form_files')!;
      await q(statement.sql, ['alice']);
      const left = (await q(`SELECT id FROM form_files`)) as Array<{ id: string }>;
      expect(left.map((r) => r.id)).toEqual([out.fileId]);
    });
  });

  describe('the purge', () => {
    it('deletes a guest file unsent for more than 24 h, blob first under its synthetic owner, then the row', async () => {
      const old = await upload(1);
      const fresh = await upload(2);
      await q(`UPDATE form_files SET "createdAt" = NOW() - interval '25 hours' WHERE id = $1`, [
        old.fileId,
      ]);
      await q(`UPDATE form_files SET "createdAt" = NOW() - interval '23 hours' WHERE id = $1`, [
        fresh.fileId,
      ]);

      const report = await scheduler.purgeOnce();

      expect(report.unsent).toMatchObject({ due: 1, gone: 1 });
      expect(blobs.has(old.fileId)).toBe(false);
      expect(blobs.has(fresh.fileId)).toBe(true);
      const left = (await q(`SELECT id FROM form_files`)) as Array<{ id: string }>;
      expect(left.map((r) => r.id)).toEqual([fresh.fileId]);
      // The media service was asked under the owner the blob was stored under: a guest has no account.
      expect(purgeCalls.flat()).toEqual([
        { mediaId: old.fileId, ownerId: guestFileOwnerId(FORM_A) },
      ]);
    });

    // A member's file keeps the rule it had: purged past its day, not before. Control: the guest
    // predicate widened to every unsent row of any age -> the fresh member row below is taken.
    it("does not take a member's unsent file before its day, nor a guest's file already sent", async () => {
      const member = randomUUID();
      await q(
        `INSERT INTO form_files (id, "formId", "itemId", "uploaderId", "contentType", "fileName", "sizeBytes", "createdAt")
         VALUES ($1, $2, 'q_cv', 'alice', 'application/pdf', 'cv.pdf', 10, NOW() - interval '23 hours')`,
        [member, FORM_A]
      );
      blobs.set(member, 'alice');
      const out = await upload(1);
      const sub = await submission();
      await attachGuest(sub, out.fileId, out.claim);
      await q(
        `UPDATE form_files SET "createdAt" = NOW() - interval '30 hours', "attachedAt" = NOW() WHERE id = $1`,
        [out.fileId]
      );

      const report = await scheduler.purgeOnce();

      expect(report.unsent.due).toBe(0);
      expect(blobs.has(member)).toBe(true);
      expect(blobs.has(out.fileId)).toBe(true);
    });

    it("purges a guest's ANSWER file after the form's retention, and the answer stays", async () => {
      const out = await upload(1);
      const sub = await submission();
      await attachGuest(sub, out.fileId, out.claim);
      await q(`UPDATE form_files SET "attachedAt" = NOW() - interval '8 days' WHERE id = $1`, [
        out.fileId,
      ]);

      const report = await scheduler.purgeOnce();

      expect(report.answerFiles).toMatchObject({ due: 1, gone: 1 });
      expect(blobs.has(out.fileId)).toBe(false);
      const [row] = await q(`SELECT "submissionId", "purgedAt" FROM form_files WHERE id = $1`, [
        out.fileId,
      ]);
      expect(row.submissionId).toBe(sub.id);
      expect(row.purgedAt).not.toBeNull();
      // The visitor key goes with the blob: it counted a stored file, and there is none.
      const [purged] = await q(`SELECT "guestVisitorKey" FROM form_files WHERE id = $1`, [
        out.fileId,
      ]);
      expect(purged.guestVisitorKey).toBeNull();
      expect(purgeCalls.flat()).toEqual([
        { mediaId: out.fileId, ownerId: guestFileOwnerId(FORM_A) },
      ]);
    });
  });
});
