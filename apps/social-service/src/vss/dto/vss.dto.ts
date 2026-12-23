import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBase64,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FORGET_PAGE } from '../vss-forget';
import { BLOB_CHUNK_COUNTS, BLOB_CHUNK_STORED_BYTES } from '../vss-blobs';
import { PAIRING_MESSAGE_BASE64_MAX } from '../vss-pairing';

/** Half a mebibyte of entry: a long report and its seals, many times over. */
export const ENTRY_MAX_BYTES = 512 * 1024;
const BASE64_MAX = Math.ceil(ENTRY_MAX_BYTES / 3) * 4;
/** The form, the emergency resources and the acknowledgement, as JSON text. */
const DOCUMENT_MAX_CHARS = 128 * 1024;
const HEX_32 = /^[0-9a-f]{64}$/;
/** A chunk of an attachment as base64 (`vss-blobs.ts`). */
const CHUNK_BASE64_MAX = Math.ceil(BLOB_CHUNK_STORED_BYTES / 3) * 4;

/** An administrator opens a dispositif; its root referent signs its first entry. */
export class CreateDispositifDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  /** The account of the salaried referent. */
  @Matches(HEX_32)
  root: string;

  @IsBoolean()
  demonstration: boolean;
}

/** The next entry of the referent chain. */
export class ChainEntryDto {
  @IsBase64()
  @MaxLength(8 * 1024)
  entry: string;

  /** The text whose hash the entry publishes, for a `publish-form` alone. */
  @IsOptional()
  @IsString()
  @MaxLength(DOCUMENT_MAX_CHARS)
  document?: string;
}

/** The next entry of a dossier, by a referent. */
export class DossierEntryDto {
  @IsBase64()
  @MaxLength(BASE64_MAX)
  entry: string;
}

/**
 * Entries a referent's phone holds and a server restored from a backup lost, handed back in order.
 * Each is judged as when it was first kept; none needs to be the sender's own.
 */
export class RestoreEntriesDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(256)
  @IsBase64({}, { each: true })
  @MaxLength(BASE64_MAX, { each: true })
  entries: string[];
}

/** One dossier a device confirms it forgot, under the generation it was listed with. */
export class ForgottenDto {
  @Matches(HEX_32)
  id: string;

  @Matches(/^[0-9]{1,18}$/)
  generation: string;
}

/** A referent device confirms it forgot the dossiers the server told it to forget. */
export class AckDestroyedDto {
  @Matches(HEX_32)
  device: string;

  @IsArray()
  @ArrayMaxSize(FORGET_PAGE)
  @ValidateNested({ each: true })
  @Type(() => ForgottenDto)
  dossiers: ForgottenDto[];
}

/** Asks what a deposit will cost, naming its entry by hash. */
export class ChallengeDto {
  @Matches(HEX_32)
  openHash: string;
}

/** A report, and the work done for it. */
export class DepositDto extends DossierEntryDto {
  @IsBase64()
  @MaxLength(64)
  challenge: string;

  @Matches(/^[0-9a-f]{16}$/)
  nonce: string;
}

/**
 * What the follow-up code gives. IN THE BODY, never in the URL: a URL is what proxies write down.
 */
export class DepositorDto {
  @Matches(/^[0-9a-f]{32}$/)
  locator: string;

  @Matches(HEX_32)
  token: string;
}

/** A depositor reads their dossier, from the entry they do not have yet. */
export class DepositorReadDto extends DepositorDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  from?: number;
}

/** A depositor adds an entry to their dossier. */
export class DepositorEntryDto extends DepositorDto {
  @IsBase64()
  @MaxLength(BASE64_MAX)
  entry: string;
}

// --- Attachments (`vss-blobs.ts`) ------------------------------------------------------------------

/** One chunk of an attachment: which file of the dossier, and where in it. */
export class BlobChunkRefDto extends DepositorDto {
  @Matches(/^[0-9a-f]{32}$/)
  blob: string;

  @IsInt()
  @Min(0)
  @Max(23)
  index: number;
}

/** A depositor sends one chunk of an attachment. */
export class BlobChunkDto extends BlobChunkRefDto {
  @IsIn([...BLOB_CHUNK_COUNTS])
  count: number;

  @IsBase64()
  @MaxLength(CHUNK_BASE64_MAX)
  data: string;
}

/** One message a phone leaves in a pairing mailbox: opaque bytes the PC alone can open. */
export class PairingMessageDto {
  @IsBase64()
  @MaxLength(PAIRING_MESSAGE_BASE64_MAX)
  message: string;
}
