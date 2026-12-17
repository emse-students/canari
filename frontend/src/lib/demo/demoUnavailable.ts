import { Log } from '$lib/utils/Log';

/**
 * The one way a demo stand-in refuses: logged at warning with what was asked for, then thrown, so the
 * missing piece is named on the console and never silently empty.
 *
 * @param what The call that has no demo implementation.
 */
export function demoUnavailable(what: string): never {
  Log.w('DEMO', `${what} has no demo implementation (the demo carries no cryptography)`);
  throw new Error(`[demo] ${what} is not available in the demo`);
}
