/** Stand-in for the generated `mail_tls.js` in a DEMO build: the demo never opens a mail connection. */
import { demoUnavailable } from '../demoUnavailable';

/** The `init` the loader calls: accepts anything and does nothing. */
export default async function init(_input?: unknown): Promise<void> {
  void _input;
}

/** The TLS client of the mail engine: constructing it refuses. */
export class MailTlsClient {
  constructor() {
    demoUnavailable('MailTlsClient');
  }
}
