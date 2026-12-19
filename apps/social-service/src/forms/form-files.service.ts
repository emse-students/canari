import {
  BadRequestException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository, type EntityManager } from 'typeorm';
import { firstValueFrom } from 'rxjs';
import FormData from 'form-data';
import { FormFile } from './entities/form-file.entity';
import { Form } from './entities/form.entity';
import { respondentFormWhere } from './form-status';
import { mediaUrl } from '../internal/service-urls';
import { describeHttpError } from '../common/http-error-log';
import {
  GUEST_FILE_CLAIM_RE,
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

/**
 * THE FILE QUESTION OF A FORM - upload, ownership at submit, the managers' download.
 *
 * A file answer is the one answer the server must be able to READ: the form's manager opens the CV,
 * exactly as they read a text answer, so it is not end-to-end encrypted. It is stored by the media
 * service as class `form-file` - plaintext, and served by `GET /media/internal/form-file/:id` only,
 * because neither `GET /media/:id` nor the push proxy's `GET /media/internal/:id` has a per-object
 * ACL. The ONLY reader is `download` below, behind
 * `assertFormManager`. See docs/wiki/frontend/modules/forms.md ("The file question").
 *
 * The answer stores the file's id; this service's table (`form_files`, migration 085) is where that
 * id means something - and where the purge reads its state from (`form-file-retention.scheduler.ts`).
 */

/** The question type whose answer is a file. */
export const FILE_QUESTION_TYPE = 'file';

/**
 * The largest file one answer may carry: 8 MiB, the frontend's per-request budget
 * (`MEDIA_REQUEST_BODY_BUDGET_BYTES`). The host WAF drops any body over 10 MiB with no answer
 * (docs/wiki/infrastructure/host-waf-body-limit.md), and the file travels in ONE multipart request,
 * so the cap leaves 2 MiB for the envelope. A CV is well under 2 MiB as a PDF; a phone photo of a
 * paper document is 2-6 MiB.
 */
export const FORM_FILE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * How long an upload may wait for its answer: one day. An upload not sent within it is purged, and
 * an answer can no longer cite it - the two read the same column with the same bound, so a file is
 * never both attachable and being deleted.
 */
export const FORM_FILE_UPLOAD_WINDOW_DAYS = 1;

/** Uploads one member may hold on one form without having sent them, within the window above. */
export const FORM_FILE_MAX_PENDING = 10;

/** The longest question id a file can be filed under: `form_files."itemId"` is varchar(64). */
export const FORM_ITEM_ID_MAX_LENGTH = 64;

/** The bounds and default of `forms.fileRetentionDays` (decisions D23, D41). */
export const FILE_RETENTION_MIN_DAYS = 1;
export const FILE_RETENTION_MAX_DAYS = 30;
export const FILE_RETENTION_DEFAULT_DAYS = 7;

/** The types a file answer may be: what a CV, a certificate or a photo of one is. */
export type FormFileType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';

const EXTENSIONS: Record<FormFileType, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * The type of a file, READ FROM ITS BYTES, or null when it is none of the four allowed.
 *
 * The client's declared MIME type is not looked at: it is a string the client chose, and the type
 * stored here is the `Content-Type` a manager's browser will be handed. An HTML page renamed `cv.pdf`
 * has no PDF signature and is refused.
 */
export function detectFormFileType(data: Buffer): FormFileType | null {
  if (data.length >= 5 && data.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'application/pdf';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length >= png.length && png.every((byte, i) => data[i] === byte)) {
    return 'image/png';
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('latin1') === 'RIFF' &&
    data.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * What a file name must not carry: the C0 and C1 control characters, DEL, the double quote a
 * `Content-Disposition` header cannot hold, and the BIDIRECTIONAL controls (U+200E/F, U+061C,
 * U+202A-202E, U+2066-2069) - a right-to-left override turns `cv[U+202E]fdp.exe` into a name that
 * READS `cvexe.pdf` on the manager's screen.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f"‎‏؜‪-‮⁦-⁩]/g;

/**
 * The name a file is filed under: the device's own name, without a path or {@link UNSAFE_NAME_CHARS},
 * and with the extension of its REAL type. Multer hands the name over as latin1 (busboy's default),
 * so UTF-8 bytes are re-read as such. A name that cleans to nothing is the id's first eight
 * characters, never a word in some language.
 */
export function cleanFileName(raw: string | undefined, type: FormFileType, fileId: string): string {
  const decoded = Buffer.from(raw ?? '', 'latin1').toString('utf8');
  const base = decoded.split(/[\\/]/).pop() ?? '';
  const printable = base.replace(UNSAFE_NAME_CHARS, '');
  const stem = printable
    .replace(/\.[^.]*$/, '')
    .trim()
    .slice(0, 180);
  return `${stem || fileId.slice(0, 8)}.${EXTENSIONS[type]}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One question's file answer, as cited by a submission. */
export interface FileAnswer {
  itemId: string;
  fileId: string;
}

/** What a manager's screen knows of one answer's file: its saved name, and whether it is purged. */
export interface AnswerFileState {
  fileName: string;
  purged: boolean;
}

/** Whether a form's questions ask for a file. */
export function hasFileQuestion(items: Array<{ type?: string }> | undefined): boolean {
  return (items ?? []).some((item) => item.type === FILE_QUESTION_TYPE);
}

/**
 * The file answers a submission cites, one per FILE question that has a value - checked for SHAPE
 * here (an id string), for ownership by `attach`. Every file question is read, visible or not: an
 * answer stored under a hidden question is stored all the same, so it must be one the member owns.
 *
 * @throws BadRequestException on a value that is not a file id.
 */
export function fileAnswersOf(
  items: Array<{ id: string; type?: string }>,
  answers: Record<string, unknown> | undefined
): FileAnswer[] {
  const out: FileAnswer[] = [];
  for (const item of items) {
    if (item.type !== FILE_QUESTION_TYPE) continue;
    const value = answers?.[item.id];
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || !UUID_RE.test(value)) {
      throw new BadRequestException('A file answer must name a file uploaded for this question.');
    }
    out.push({ itemId: item.id, fileId: value });
  }
  return out;
}

/** What a guest's upload answers: a member's, plus the claim shown ONCE (only its hash is stored). */
export interface UploadedGuestFile extends UploadedFormFile {
  claim: string;
}

/** What an upload answers: the id the answer will carry, and what the page shows of the file. */
export interface UploadedFormFile {
  fileId: string;
  fileName: string;
  sizeBytes: number;
  contentType: FormFileType;
}

@Injectable()
export class FormFilesService {
  private readonly logger = new Logger(FormFilesService.name);

  constructor(
    @InjectRepository(FormFile) private readonly fileRepo: Repository<FormFile>,
    @InjectRepository(Form) private readonly formRepo: Repository<Form>,
    private readonly http: HttpService
  ) {}

  /**
   * Stores a member's file for one FILE question of a form, before the answer is sent.
   *
   * Refused: a form that is gone, public, not open or closed; a question that is not a file question
   * of this form; an empty or oversized file; a type other than PDF, JPEG, PNG or WebP (read from the
   * bytes); a member already holding {@link FORM_FILE_MAX_PENDING} unsent uploads on this form.
   */
  async upload(
    formId: string,
    itemId: string | undefined,
    file: { buffer: Buffer; size: number; originalname?: string },
    uploaderId: string,
    authorization?: string
  ): Promise<UploadedFormFile> {
    const { item } = await this.fileQuestionOf(formId, itemId, 'member');
    const contentType = this.inspectFile(file, FORM_FILE_MAX_BYTES, formId);

    // Read before the bytes travel, so a member at the cap is told without an 8 MiB round trip. NOT
    // the gate: two uploads in flight both pass it. The gate is the same count, under a lock, in the
    // transaction that writes the row (below).
    await this.assertPendingRoom(this.fileRepo.manager, formId, uploaderId);

    const { mediaId: fileId, sizeBytes } = await this.storeBlob(
      file.buffer,
      uploaderId,
      authorization
    );
    const fileName = cleanFileName(file.originalname, contentType, fileId);
    try {
      await this.fileRepo.manager.transaction(async (tx) => {
        // One member's uploads on one form are written one at a time, so the count below cannot be
        // read by two writers at once: an advisory lock on the pair, released with the transaction.
        await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          `form_files:${formId}:${uploaderId}`,
        ]);
        await this.assertPendingRoom(tx, formId, uploaderId);
        await tx.insert(FormFile, {
          id: fileId,
          formId,
          itemId: item.id,
          uploaderId,
          contentType,
          fileName,
          sizeBytes,
          submissionId: null,
          attachedAt: null,
          purgedAt: null,
        });
      });
    } catch (e) {
      await this.takeBlobBack(fileId, uploaderId, e);
      throw e;
    }
    this.logger.log(
      `[FORM_FILES] upload ${fileId} form=${formId.slice(0, 8)} item=${item.id} ${contentType} ${sizeBytes} B stored (${file.buffer.length} B received)`
    );
    return { fileId, fileName, sizeBytes, contentType };
  }

  /**
   * The form and the FILE question an upload is for, or the refusal. A draft answers what an absent
   * form answers: nobody uploads to a form nobody may answer. A member's upload is refused on a public
   * form (a guest's path is {@link uploadGuest}, and the two are mutually exclusive by the form's own
   * flag); a guest's on a form that is not public (a 404, as `getPublic`) or is anonymous (a file
   * still names its sender in the manager's sight, and an anonymous form promised not to).
   */
  private async fileQuestionOf(
    formId: string,
    itemId: string | undefined,
    who: 'member' | 'guest'
  ): Promise<{ form: Form; item: { id: string; type?: string } }> {
    if (
      typeof itemId !== 'string' ||
      itemId.length === 0 ||
      itemId.length > FORM_ITEM_ID_MAX_LENGTH
    ) {
      throw new BadRequestException('This question does not ask for a file.');
    }
    const form = await this.formRepo.findOne({ where: respondentFormWhere(formId) });
    if (!form || (who === 'guest' && !form.isPublic)) throw new NotFoundException('Form not found');
    const item = (form.items ?? []).find((i: { id: string }) => i.id === itemId);
    if (!item || item.type !== FILE_QUESTION_TYPE) {
      this.logger.debug(`[FORM_FILES] upload refused: no file question ${itemId} on ${formId}`);
      throw new BadRequestException('This question does not ask for a file.');
    }
    if (who === 'member' && form.isPublic) {
      throw new BadRequestException('A public form cannot receive a file.');
    }
    if (who === 'guest' && form.anonymous) {
      this.logger.debug(`[FORM_FILES] guest upload refused: ${formId} is anonymous`);
      throw new BadRequestException('An anonymous form cannot receive a file.');
    }
    if (form.opensAt && new Date(form.opensAt) > new Date()) {
      throw new BadRequestException('The form is not open yet.');
    }
    if (form.closedAt && new Date(form.closedAt) < new Date()) {
      throw new BadRequestException('The form is closed.');
    }
    return { form, item };
  }

  /** The type of an upload read from its bytes, or the refusal: empty, over `maxBytes`, not a PDF or image. */
  private inspectFile(
    file: { buffer: Buffer; size: number },
    maxBytes: number,
    formId: string
  ): FormFileType {
    if (!file.buffer || file.size === 0) {
      throw new BadRequestException('The file is empty.');
    }
    if (file.size > maxBytes || file.buffer.length > maxBytes) {
      throw new PayloadTooLargeException(`A file answer is at most ${maxBytes} bytes.`);
    }
    const contentType = detectFormFileType(file.buffer);
    if (!contentType) {
      this.logger.debug(`[FORM_FILES] upload refused: not a PDF, JPEG, PNG or WebP (${formId})`);
      throw new BadRequestException('A file answer must be a PDF, JPEG, PNG or WebP file.');
    }
    return contentType;
  }

  /**
   * The blob exists and no row names it: nothing would ever purge it. Taken back now, and if that
   * fails too the line says which object is stranded. A refusal that already said what it is (a
   * limit) is a WARN here; any other failure is an ERROR.
   */
  private async takeBlobBack(fileId: string, ownerId: string, cause: unknown): Promise<void> {
    if (cause instanceof HttpException && cause.getStatus() < 500) {
      this.logger.warn(
        `[FORM_FILES] ${fileId} lost the race for the last pending slot - taken back`
      );
    } else if (!(cause instanceof HttpException)) {
      this.logger.error(
        `[FORM_FILES] row insert failed for ${fileId} - deleting its blob: ${describeHttpError(cause)}`
      );
    }
    const outcome = (await this.purgeBlobs([{ mediaId: fileId, ownerId }]))[fileId];
    if (outcome !== 'deleted' && outcome !== 'absent') {
      this.logger.error(`[FORM_FILES] blob ${fileId} is STRANDED (purge said ${outcome})`);
    }
  }

  /**
   * Stores a GUEST's file for one FILE question of a public form, before the answer is sent
   * (decision 2026-12-17). The member path's twin: the same type check from the bytes, the same
   * media-service class, but a 5 MB cap, no account - the row carries a hash of a claim secret
   * and the visitor key instead of an uploader - and three limits counted from the rows under ONE
   * advisory lock, so twelve parallel uploads cannot overshoot any of them:
   *
   * - {@link GUEST_FILE_PER_ADDRESS} unsent files per address and form (429 `GUEST_FILE_LIMIT`);
   * - {@link GUEST_FILE_PER_FORM} unsent files and {@link GUEST_FILE_FORM_BYTES} per form
   *   (429 `GUEST_FILE_FORM_QUOTA`);
   * - {@link GUEST_FILE_GLOBAL_BYTES} across every form (503 `GUEST_FILE_GLOBAL_QUOTA`, logged at
   *   ERROR: it means the platform is being filled).
   *
   * Answers the claim ONCE: only its SHA-256 is stored, and the submit must quote it.
   */
  async uploadGuest(
    formId: string,
    itemId: string | undefined,
    file: { buffer: Buffer; size: number; originalname?: string },
    visitorAddress: string
  ): Promise<UploadedGuestFile> {
    this.logger.debug(`[FORM_FILES] guest upload form=${formId.slice(0, 8)}`);
    const { item } = await this.fileQuestionOf(formId, itemId, 'guest');
    const contentType = this.inspectFile(file, GUEST_FILE_MAX_BYTES, formId);
    const visitorKey = guestVisitorKey(formId, visitorAddress);

    // Read before the bytes travel, so a visitor at a limit is told without a 5 MB round trip. NOT
    // the gate: parallel uploads all pass it. The gate is the same count under the lock below.
    await this.assertGuestRoom(this.fileRepo.manager, formId, visitorKey, file.buffer.length);

    const ownerId = guestFileOwnerId(formId);
    const { mediaId: fileId, sizeBytes } = await this.storeBlob(file.buffer, ownerId);
    const fileName = cleanFileName(file.originalname, contentType, fileId);
    const { claim, claimHash } = newFileClaim();
    try {
      await this.fileRepo.manager.transaction(async (tx) => {
        // ONE lock for every guest upload of the platform: the global total is a count over all the
        // rows, so the writers it bounds are all of them. An upload holds it for one count and one insert.
        await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('form_files:guest', 0))`);
        await this.assertGuestRoom(tx, formId, visitorKey, sizeBytes);
        await tx.insert(FormFile, {
          id: fileId,
          formId,
          itemId: item.id,
          uploaderId: null,
          claimHash,
          guestVisitorKey: visitorKey,
          contentType,
          fileName,
          sizeBytes,
          submissionId: null,
          attachedAt: null,
          purgedAt: null,
        });
      });
    } catch (e) {
      await this.takeBlobBack(fileId, ownerId, e);
      throw e;
    }
    this.logger.log(
      `[FORM_FILES] guest upload ${fileId} form=${formId.slice(0, 8)} item=${item.id} ${contentType} ${sizeBytes} B stored`
    );
    return { fileId, claim, fileName, sizeBytes, contentType };
  }

  /**
   * Refuses a guest upload of `incomingBytes` that one of the limits would exceed. Two different
   * things are counted, and mixing them was the first draft's hole:
   *
   * - what a visitor holds UNSENT (`GUEST_FILE_PER_ADDRESS`): a flow limit, which a sent answer
   *   releases - it is what stops one address parking files nobody will answer with;
   * - what is STORED, sent or not (every guest row not yet purged: the per-form 200 files and 400
   *   MB, the 2 GB overall, and `GUEST_FILE_PER_ADDRESS_STORED` per address and form): disk in use. A
   *   file leaves the unsent state at submit but lives `fileRetentionDays` more, so counting only
   *   unsent rows let one address loop upload, submit, upload and store gigabytes while every
   *   quota read zero. A row counts until the purge takes its blob (`purgedAt`), never by a clock.
   *
   * Order: the visitor's own limits first (a flooder learns its own wall), the form's, then the
   * platform's. Called twice per upload: once before the bytes travel (cheap, no lock, so a
   * refused flood never stores a blob) and once under the lock, which is the gate.
   */
  private async assertGuestRoom(
    db: Pick<EntityManager, 'query'>,
    formId: string,
    visitorKey: string,
    incomingBytes: number
  ): Promise<void> {
    const [row] = (await db.query(
      `SELECT count(*) FILTER (WHERE "formId" = $1 AND "guestVisitorKey" = $2
                                 AND "submissionId" IS NULL)::int AS unsent,
              count(*) FILTER (WHERE "formId" = $1 AND "guestVisitorKey" = $2)::int AS stored_mine,
              count(*) FILTER (WHERE "formId" = $1)::int AS form_files,
              COALESCE(sum("sizeBytes") FILTER (WHERE "formId" = $1), 0)::bigint AS form_bytes,
              COALESCE(sum("sizeBytes"), 0)::bigint AS global_bytes
         FROM form_files
        WHERE "claimHash" IS NOT NULL AND "purgedAt" IS NULL`,
      [formId, visitorKey]
    )) as Array<{
      unsent: number;
      stored_mine: number;
      form_files: number;
      form_bytes: string;
      global_bytes: string;
    }>;
    const formBytes = Number(row.form_bytes);
    const globalBytes = Number(row.global_bytes);
    if (row.unsent >= GUEST_FILE_PER_ADDRESS || row.stored_mine >= GUEST_FILE_PER_ADDRESS_STORED) {
      this.logger.warn(
        `[FORM_FILES] guest upload refused: a visitor holds ${row.unsent} unsent and ${row.stored_mine} stored files on form=${formId.slice(0, 8)}`
      );
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: GUEST_FILE_LIMIT,
          message: 'Too many files from this address on this form. Send your answer first.',
        },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    if (
      row.form_files >= GUEST_FILE_PER_FORM ||
      formBytes + incomingBytes > GUEST_FILE_FORM_BYTES
    ) {
      this.logger.warn(
        `[FORM_FILES] guest upload refused: form=${formId.slice(0, 8)} stores ${row.form_files} guest files, ${formBytes} B`
      );
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: GUEST_FILE_FORM_QUOTA,
          message: 'This form cannot take more files right now. Try again later.',
        },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    if (globalBytes + incomingBytes > GUEST_FILE_GLOBAL_BYTES) {
      // Totals only, never an address or a form: it means the platform is being filled.
      this.logger.error(
        `[FORM_FILES] guest file quota reached: ${globalBytes} B stored of ${GUEST_FILE_GLOBAL_BYTES} B, incoming ${incomingBytes} B`
      );
      throw new HttpException(
        {
          statusCode: HttpStatus.SERVICE_UNAVAILABLE,
          code: GUEST_FILE_GLOBAL_QUOTA,
          message: 'Files cannot be received right now. Try again later.',
        },
        HttpStatus.SERVICE_UNAVAILABLE
      );
    }
  }

  /**
   * Refuses (429) a member already holding {@link FORM_FILE_MAX_PENDING} unsent uploads on a form
   * within the upload window. The window is counted in hours (24 x days), as everywhere a
   * `form_files` predicate is written.
   */
  private async assertPendingRoom(
    db: Pick<EntityManager, 'query'>,
    formId: string,
    uploaderId: string
  ): Promise<void> {
    const [{ pending }] = (await db.query(
      `SELECT count(*)::int AS pending FROM form_files
        WHERE "formId" = $1 AND "uploaderId" = $2 AND "submissionId" IS NULL
          AND "purgedAt" IS NULL AND "createdAt" > NOW() - make_interval(hours => 24 * $3::int)`,
      [formId, uploaderId, FORM_FILE_UPLOAD_WINDOW_DAYS]
    )) as Array<{ pending: number }>;
    if (pending >= FORM_FILE_MAX_PENDING) {
      this.logger.warn(
        `[FORM_FILES] upload refused: user=${uploaderId.slice(0, 8)} holds ${pending} unsent files on form=${formId.slice(0, 8)}`
      );
      throw new HttpException(
        'Too many files waiting to be sent on this form. Send your answer first.',
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
  }

  /**
   * Ties the files a submission cites to it, INSIDE the submission's transaction - one statement per
   * file, so ownership is checked and taken in the same write and two answers cannot claim one file.
   *
   * THE OWNERSHIP RULE: the file was uploaded by THIS member, for THIS form and THIS question, is not
   * purged, and is either unsent and inside its upload window, or already this submission's (a paid
   * form re-submitted while pending reuses its row). Anything else throws, and the submission rolls
   * back with it.
   *
   * `attachedAt` - where retention counts from - is the LATER of the transaction's `NOW()` and the
   * submission's `createdAt`. A pending submission that is REUSED keeps its old `createdAt`, and
   * counting from it would cut the file's life short by however long the row waited; `NOW()` alone
   * is this answer's moment.
   *
   * `NOW()` is the transaction's START, so the window closes at the instant the transaction began,
   * not when it commits. A submission begun a hair before the 24th hour of an upload can therefore
   * claim a file the purge, judging at its own later instant, has just selected as unsent. The
   * overlap is the length of one submission's transaction at that one boundary, and its worst case
   * is BENIGN and visible: the blob goes, the answer keeps the id, and the manager's first download
   * meets the media service's 404, marks the row purged and reads "file deleted". Accepted, not
   * healed silently (decided in review of #1908).
   */
  async attach(
    manager: EntityManager,
    submission: { id: string; createdAt: Date },
    formId: string,
    uploaderId: string,
    files: FileAnswer[]
  ): Promise<void> {
    for (const { itemId, fileId } of files) {
      const rows = (await manager.query(
        `WITH claimed AS (
           UPDATE form_files SET "submissionId" = $1, "attachedAt" = GREATEST(NOW(), $2::timestamptz)
            WHERE id = $3 AND "formId" = $4 AND "itemId" = $5 AND "uploaderId" = $6
              AND "purgedAt" IS NULL
              AND (("submissionId" IS NULL
                    AND "createdAt" > NOW() - make_interval(hours => 24 * $7::int))
                   OR "submissionId" = $1)
            RETURNING id)
         SELECT id FROM claimed`,
        [
          submission.id,
          submission.createdAt,
          fileId,
          formId,
          itemId,
          uploaderId,
          FORM_FILE_UPLOAD_WINDOW_DAYS,
        ]
      )) as Array<{ id: string }>;
      if (rows.length === 0) {
        this.logger.warn(
          `[FORM_FILES] submit refused: file ${fileId} is not user=${uploaderId.slice(0, 8)}'s upload for item=${itemId} of form=${formId.slice(0, 8)}, or has expired`
        );
        throw new BadRequestException(
          'A file in this answer was not uploaded by you for this question, or has expired. Upload it again.'
        );
      }
    }
  }

  /**
   * Ties the files a GUEST's answer cites to it, inside the submission's transaction: the member
   * rule with the claim in place of the uploader. The row must be a guest's (no uploader), of THIS
   * form and question, unpurged, unsent and inside its window, and its `claimHash` must be the hash
   * of the claim the answer quotes - a file id without its claim attaches nothing. The visitor key
   * STAYS while the file is stored: it counts the visitor's stored files (`assertGuestRoom`), and
   * the purge clears it with the blob.
   *
   * @throws BadRequestException when a file is not claimable; the submission rolls back with it.
   */
  async attachGuest(
    manager: EntityManager,
    submission: { id: string; createdAt: Date },
    formId: string,
    files: Array<FileAnswer & { claim: string | undefined }>
  ): Promise<void> {
    for (const { itemId, fileId, claim } of files) {
      // A claim of any other shape is the one answer a wrong claim gets, never a TypeError (a 500).
      const rows =
        typeof claim === 'string' && GUEST_FILE_CLAIM_RE.test(claim)
          ? ((await manager.query(
              `WITH claimed AS (
               UPDATE form_files
                  SET "submissionId" = $1, "attachedAt" = GREATEST(NOW(), $2::timestamptz)
                WHERE id = $3 AND "formId" = $4 AND "itemId" = $5 AND "uploaderId" IS NULL
                  AND "claimHash" = $6 AND "purgedAt" IS NULL
                  AND (("submissionId" IS NULL
                        AND "createdAt" > NOW() - make_interval(hours => 24 * $7::int))
                       OR "submissionId" = $1)
                RETURNING id)
             SELECT id FROM claimed`,
              [
                submission.id,
                submission.createdAt,
                fileId,
                formId,
                itemId,
                hashFileClaim(claim),
                FORM_FILE_UPLOAD_WINDOW_DAYS,
              ]
            )) as Array<{ id: string }>)
          : [];
      if (rows.length === 0) {
        // The claim is never logged: it is the secret.
        this.logger.warn(
          `[FORM_FILES] guest submit refused: file ${fileId} is not claimable for item=${itemId} of form=${formId.slice(0, 8)} (wrong or missing claim, or expired)`
        );
        throw new BadRequestException(
          'A file in this answer was not uploaded for this question, or has expired. Upload it again.'
        );
      }
    }
  }

  /**
   * The files these submissions carry, by id: the name the manager's download is saved under, and
   * whether the purge took it. The name travels here rather than in the download's
   * Content-Disposition because a cross-origin client (the native shells) cannot read that header.
   */
  async answerFiles(submissionIds: string[]): Promise<Map<string, AnswerFileState>> {
    if (submissionIds.length === 0) return new Map();
    const rows = (await this.fileRepo.query(
      `SELECT id, "fileName", "purgedAt" IS NOT NULL AS purged
         FROM form_files WHERE "submissionId" = ANY($1::uuid[])`,
      [submissionIds]
    )) as Array<{ id: string; fileName: string; purged: boolean }>;
    return new Map(rows.map((r) => [r.id, { fileName: r.fileName, purged: r.purged }]));
  }

  /** The ids of the purged files among these submissions' - what reads as "file deleted". */
  async deletedFileIds(submissionIds: string[]): Promise<Set<string>> {
    const files = await this.answerFiles(submissionIds);
    return new Set([...files].filter(([, state]) => state.purged).map(([id]) => id));
  }

  /**
   * The bytes of one answer's file, for a manager - the caller has run `assertFormManager` on
   * `formId`. Only a file SENT with an answer of THIS form is served: an id from another form, or an
   * upload nobody sent, is a 404. A purged file is a 410.
   *
   * When the media service answers that the blob is gone (an account deletion takes its uploader's
   * files), the row is marked purged here: the media service's answer is the fact the column
   * records, and the next reading says "file deleted" instead of offering a download that fails.
   */
  async download(
    formId: string,
    fileId: string
  ): Promise<{ data: Buffer; contentType: string; fileName: string }> {
    const row = await this.fileRepo.findOne({ where: { id: fileId, formId } });
    if (!row || !row.submissionId) {
      this.logger.debug(`[FORM_FILES] download: no sent file ${fileId} on form ${formId}`);
      throw new NotFoundException('File not found');
    }
    if (row.purgedAt) throw new GoneException('This file was deleted after its retention period.');

    try {
      return {
        data: await this.fetchBlob(fileId),
        contentType: row.contentType,
        fileName: row.fileName,
      };
    } catch (e) {
      if (e instanceof FileBlobGoneError) {
        this.logger.warn(
          `[FORM_FILES] file ${fileId} of form ${formId.slice(0, 8)} is gone from the media service (${e.status}) - marked purged`
        );
        await this.fileRepo.update(
          { id: fileId, purgedAt: IsNull() },
          { purgedAt: new Date(), guestVisitorKey: null }
        );
        throw new GoneException('This file was deleted.');
      }
      throw e;
    }
  }

  /**
   * The bytes of one `form-file` object, from the ONLY route that serves the class - for a caller
   * that has already decided the reader may have them (a form's manager here, a booking's organiser
   * in `BookingFilesService`). Throws {@link FileBlobGoneError} when the media service answers that
   * the blob is gone, so each caller records it on its own row.
   */
  async fetchBlob(fileId: string): Promise<Buffer> {
    try {
      const res = await firstValueFrom(
        this.http.get<ArrayBuffer>(mediaUrl(`media/internal/form-file/${fileId}`), {
          headers: { 'x-internal-secret': process.env.INTERNAL_SECRET ?? '' },
          responseType: 'arraybuffer',
          // The media service never STORES a form file over this cap (its own FORM_FILE_MAX_BYTES,
          // checked after the metadata strip re-encodes an image), so the bound is the cap itself.
          maxContentLength: FORM_FILE_MAX_BYTES,
        })
      );
      return Buffer.from(res.data);
    } catch (e) {
      const status = (e as { response?: { status?: number } })?.response?.status;
      if (status === 404 || status === 410) throw new FileBlobGoneError(status);
      this.logger.error(`[FORM_FILES] download of ${fileId} failed: ${describeHttpError(e)}`);
      throw e;
    }
  }

  /**
   * Asks the media service to delete form files, each on its uploader's name; one outcome per id.
   * THROWS on a transport or HTTP failure, so a caller never reads a success it did not get.
   */
  async purgeBlobs(
    items: Array<{ mediaId: string; ownerId: string }>
  ): Promise<Record<string, FileBlobOutcome>> {
    if (items.length === 0) return {};
    const res = await firstValueFrom(
      this.http.post<{ results: Record<string, FileBlobOutcome> }>(
        mediaUrl('media/internal/form-file-purge'),
        { items },
        { headers: { 'x-internal-secret': process.env.INTERNAL_SECRET ?? '' } }
      )
    );
    return res.data?.results ?? {};
  }

  /**
   * Stores the bytes as a `form-file` for `uploaderId`. The media service re-encodes an image
   * without its metadata (EXIF, GPS), so `sizeBytes` is what it STORED, not what was received.
   * Its 422 - an image that does not decode, declares over 40 Mpx, or cannot be re-encoded within
   * the cap - is the member's file, answered as a 400. Also the store of a booking's file
   * (`BookingFilesService`): one class, one route, two modules.
   *
   * `authorization` is the member's OWN bearer header, as nginx passed it: forwarded so the media
   * service can date the upload from the token's mint time, which it verifies itself - this service
   * states no date. Its `410 OWNER_ERASED` (an account erased after that token was minted) is
   * answered as the same typed 410 ({@link OwnerErasedRefusal}), never a 502.
   */
  async storeBlob(
    data: Buffer,
    uploaderId: string,
    authorization?: string
  ): Promise<{ mediaId: string; sizeBytes: number }> {
    const fd = new FormData();
    fd.append('file', data, { filename: 'answer', contentType: 'application/octet-stream' });
    fd.append('ownerId', uploaderId);
    try {
      const res = await firstValueFrom(
        this.http.post<{ mediaId: string; sizeBytes: number }>(
          mediaUrl('media/internal/form-file'),
          fd,
          {
            headers: {
              ...fd.getHeaders(),
              'x-internal-secret': process.env.INTERNAL_SECRET ?? '',
              ...(authorization ? { authorization } : {}),
            },
            maxBodyLength: FORM_FILE_MAX_BYTES + 65_536,
          }
        )
      );
      if (!res.data?.mediaId || typeof res.data.sizeBytes !== 'number') {
        throw new Error('the media service returned no mediaId or sizeBytes');
      }
      return { mediaId: res.data.mediaId, sizeBytes: res.data.sizeBytes };
    } catch (e) {
      const response = (e as { response?: { status?: number; data?: { code?: unknown } } })
        ?.response;
      const status = response?.status;
      if (status === HttpStatus.GONE && response?.data?.code === OWNER_ERASED) {
        this.logger.warn(
          '[FORM_FILES] upload refused by the media service: the account was erased'
        );
        throw new OwnerErasedRefusal();
      }
      if (status === HttpStatus.UNPROCESSABLE_ENTITY) {
        this.logger.warn(
          `[FORM_FILES] upload refused by the media service (422): ${describeHttpError(e)}`
        );
        throw new BadRequestException(
          'This image could not be read, or is too large in pixels. Send it again as a PDF.'
        );
      }
      this.logger.error(`[FORM_FILES] media upload failed: ${describeHttpError(e)}`);
      throw new HttpException('The file could not be stored. Try again.', HttpStatus.BAD_GATEWAY);
    }
  }
}

/**
 * The `code` of the media service's 410 for an account whose erasure it recorded. The media
 * service's copy is `OWNER_ERASED` in `apps/media-service/src/media/erased-owners.ts`; the app's is
 * in `frontend/src/lib/utils/mediaErrors.ts`.
 */
export const OWNER_ERASED = 'OWNER_ERASED';

/** The media service's `410 OWNER_ERASED`, answered to the member as the same typed refusal. */
export class OwnerErasedRefusal extends GoneException {
  constructor() {
    super({
      statusCode: HttpStatus.GONE,
      code: OWNER_ERASED,
      message: 'This account was deleted; the file was not stored.',
    });
  }
}

/** What the media service answers for one form file it was asked to delete. */
export type FileBlobOutcome = 'deleted' | 'absent' | 'refused' | 'failed';

/**
 * The media service answered 404 or 410 for a `form-file` object: the blob is gone (a purge, or
 * its uploader's account deletion). Classified at the throw so a caller marks its row purged on
 * the TYPE, never on a message.
 */
export class FileBlobGoneError extends Error {
  constructor(readonly status: number) {
    super(`the media service no longer holds this file (${status})`);
    this.name = 'FileBlobGoneError';
  }
}
