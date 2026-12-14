import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Request } from 'express';

/**
 * The most ciphertext ONE `POST /media/upload` carries. The client puts a whole file in one request
 * only under its request-body budget (8 MiB, `MEDIA_REQUEST_BODY_BUDGET_BYTES`) and the production
 * host drops any body over 10 MiB (`GATEWAY_MAX_BODY_BYTES`, docs/wiki/infrastructure/host-waf-body-limit.md);
 * larger files go through upload sessions, part by part. So this is the host's own limit: multer's
 * memory storage never buffers more than the host could ever deliver, whatever the platform
 * ceiling (`media_max_mb`) says - that ceiling is enforced per request by the handler and by the
 * session routes, and is NOT what bounds a single request.
 */
export const SINGLE_REQUEST_MAX_BYTES = 10 * 1024 * 1024;

/** Room for the multipart envelope (boundaries, field headers, the retention field). */
export const SINGLE_REQUEST_ENVELOPE_BYTES = 64 * 1024;

/**
 * Refuses a single-shot upload whose declared Content-Length is over the single-request bound,
 * BEFORE multer buffers a byte of it. A body with no Content-Length (chunked transfer) is left to
 * multer's own `fileSize` limit, which still caps the file part.
 */
@Injectable()
export class SingleRequestBodyGuard implements CanActivate {
  private readonly logger = new Logger(SingleRequestBodyGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const declared = Number(req.headers?.['content-length']);
    const bound = SINGLE_REQUEST_MAX_BYTES + SINGLE_REQUEST_ENVELOPE_BYTES;
    if (Number.isFinite(declared) && declared > bound) {
      this.logger.warn(
        `Single-shot upload refused before buffering: ${declared} bytes over ${bound}`
      );
      throw new PayloadTooLargeException(
        `A single request carries at most ${SINGLE_REQUEST_MAX_BYTES} bytes; use an upload session`
      );
    }
    return true;
  }
}
