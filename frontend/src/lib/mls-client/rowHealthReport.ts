/**
 * ROWS BEFORE RATCHET, MEASURED WHERE A RATE CAN BE READ (review of #3851).
 *
 * Two events of the rows-before-ratchet order said themselves only in the device's console - which is
 * collected nowhere - and in `logMlsMetric`, which prints only behind `canari_mls_debug`:
 *
 * - `acks-withheld`: an EPISODE of application acks withheld because their frames' rows are shown and
 *   not stored (`BaseMlsService.noteAcksWithheldForRows`). Reported when it OPENS (`count` = the first
 *   withheld ids) and when it CLOSES (`count` = every ack withheld meanwhile), so an episode that never
 *   closes - a transient failure that never clears - is an `opened` with no `closed` on the server.
 * - `poison-row`: a row the store refused for what it is, dropped from the rows kept (`writeOrKeep`),
 *   with the refusal's `DOMException` name (`errorName`). One report per BATCH and name, `count` the
   rows it dropped, so a large refused batch is one request.
 *
 * The server logs one line per report (`POST mls/row-health`, `[ROW_HEALTH]`, stores nothing), with
 * the reporting device and platform, so the rate against the population is one log query: how many
 * devices, how often, which `errorName`. Fire-and-forget: a lost report costs a count, never a row.
 */

/** What the device states; the platform and the reporter's identity are added where it is sent. */
export type RowHealthReport =
  | { kind: 'acks-withheld'; phase: 'opened' | 'closed'; count: number }
  | { kind: 'poison-row'; count: number; errorName: string };

/** Sends one report to the server (wired by `BaseMlsService`, which adds its platform). */
export type RowHealthReporter = (report: RowHealthReport) => Promise<unknown>;

let reporter: RowHealthReporter | null = null;
/** Whether an undelivered report was already said at WARN on this page (the rest go to debug). */
let undeliveredSaid = false;

/** Wires the reporter: one per process, the MLS service's delivery client. `null` unwires it. */
export function setRowHealthReporter(next: RowHealthReporter | null): void {
  reporter = next;
}

/** @internal Lets a Vitest case see the first undelivered report's WARN again. */
export function resetRowHealthReportForTests(): void {
  undeliveredSaid = false;
}

/**
 * Reports one row-health event to the server, fire-and-forget. With no reporter wired (a test, a
 * page before its MLS service exists) it says so at debug: nothing is lost but the count.
 *
 * AN UNDELIVERED REPORT IS SAID AT WARN ONCE PER PAGE, then at debug: a measurement that cannot
 * reach its server (offline, throttled) costs a count, and repeating that per report is noise.
 */
export function reportRowHealth(report: RowHealthReport): void {
  if (!reporter) {
    console.debug(`[ROW_HEALTH] ${report.kind} not reported: no reporter is wired`);
    return;
  }
  try {
    void reporter(report).catch((e: unknown) => {
      const line = `[ROW_HEALTH] ${report.kind} report not delivered:`;
      if (undeliveredSaid) {
        console.debug(line, String(e).slice(0, 160));
        return;
      }
      undeliveredSaid = true;
      console.warn(`${line} (said once per page)`, String(e).slice(0, 160));
    });
  } catch (e) {
    console.warn(
      `[ROW_HEALTH] ${report.kind} report threw before it left:`,
      String(e).slice(0, 160)
    );
  }
}
