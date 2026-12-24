import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { coreUrl } from '../internal/service-urls';
import { type Grid, publicGridPayload } from './grid';

/** The typed code of the 502 an admin gets when MiConnect did not take the grid. */
export const GRID_PUSH_FAILED = 'GRID_PUSH_FAILED';

/** Why a push failed, as the settings screen words it (`reason`): never branch on a message. */
export type GridPushReason = 'not_configured' | 'refused' | 'invalid' | 'upstream' | 'unreachable';

/** What a push did: `pushed: false` only on the dev estate, which must never write to MiConnect. */
export interface GridPushResult {
  pushed: boolean;
}

/** The longest one push may wait for core-service (which itself waits for MiConnect). */
const PUSH_TIMEOUT_MS = 15_000;

/**
 * PUSHES THE GRID INTO MICONNECT (WP-D1b, owner 2026-12-24: "Canari pousse la grille dans MiConnect").
 *
 * MiConnect's enrolment expressions make NO call to Canari: they read the grid from a blueprint-named
 * object in authentik's own database (`85-campus-grid.yaml`). This service is how that object is written:
 * it hands the public document (`publicGridPayload`, the very bytes `GET /api/public/campus-grid`
 * serves) to core-service, which holds the editor token and runs MiConnect's `miconnect-grid-write` flow.
 * It is called INSIDE the admin's request after every grid write (a failure is a typed 502 the screen
 * shows), and once at start-up to reconcile what a deploy or an earlier failure left behind.
 * Idempotent: pushing the same grid twice leaves the same stored copy.
 */
@Injectable()
export class GridPublisher {
  private readonly logger = new Logger(GridPublisher.name);

  /** Pushes `grid`; throws a typed 502 ({@link GRID_PUSH_FAILED}) when MiConnect did not take it. */
  async publish(grid: Grid): Promise<GridPushResult> {
    this.logger.debug(
      `[grid] pushing ${grid.campuses.length} campus(es) and ${grid.formations.length} formation(s) to MiConnect`
    );
    let res: Response;
    try {
      res = await fetch(coreUrl('internal/miconnect/campus-grid'), {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-internal-secret': process.env.INTERNAL_SECRET ?? '',
        },
        body: JSON.stringify(publicGridPayload(grid)),
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });
    } catch (e: unknown) {
      this.logger.error(
        `[grid] MiConnect was NOT given the grid: core-service did not answer (${e instanceof Error ? e.message : String(e)})`
      );
      throw this.failure('unreachable');
    }
    if (res.ok) {
      const body = (await res.json().catch(() => null)) as { pushed?: unknown } | null;
      if (body?.pushed === false) {
        this.logger.log('[grid] grid not pushed: this estate does not write to MiConnect');
        return { pushed: false };
      }
      this.logger.log('[grid] MiConnect holds the current grid');
      return { pushed: true };
    }
    const body = (await res.json().catch(() => null)) as {
      code?: unknown;
      refusal?: unknown;
    } | null;
    const reason: GridPushReason =
      body?.code === 'GRID_PUSH_NOT_CONFIGURED'
        ? 'not_configured'
        : body?.code === 'GRID_PUSH_INVALID'
          ? // Core refused the document before MiConnect saw it: Canari built a grid nothing may hold.
            'invalid'
          : body?.code === 'GRID_PUSH_UPSTREAM' && typeof body.refusal === 'string'
            ? 'refused'
            : 'upstream';
    this.logger.error(
      `[grid] MiConnect was NOT given the grid: core-service answered ${res.status} ${String(body?.code ?? '?')}${
        typeof body?.refusal === 'string' ? ` (refusal ${body.refusal})` : ''
      }`
    );
    throw this.failure(reason);
  }

  private failure(reason: GridPushReason): BadGatewayException {
    return new BadGatewayException({
      statusCode: 502,
      code: GRID_PUSH_FAILED,
      reason,
      message:
        'The change is saved in Canari, but MiConnect did not receive the grid: its enrolment still offers the previous one. Publish again.',
    });
  }
}
