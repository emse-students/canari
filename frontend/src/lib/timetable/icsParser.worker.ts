/**
 * THE ICS PARSER'S WORKER (docs/wiki/timetable.md): a relayed file is a stranger's text, and even a
 * parse that is bounded (`MAX_WORK`) may take long enough to be felt, so it never runs on the
 * interface thread. One message in (a {@link ParseJob}), one message out (a {@link ParseReply}).
 * It imports the parser and nothing of the page.
 */
import { runParseJob, type ParseJob, type ParseReply } from './icsParseJob';

self.onmessage = (event: MessageEvent<ParseJob>) => {
  // A dedicated worker only hears the page that made it, and such a message carries an empty origin;
  // anything else is not ours and is ignored.
  if (event.origin !== '') {
    console.warn('[TIMETABLE] the parse worker ignored a message from another origin');
    return;
  }
  let reply: ParseReply;
  try {
    reply = { ok: true, results: runParseJob(event.data) };
  } catch (err) {
    // The parser never throws on a file; reaching here is a defect, and the page logs it.
    console.error('[TIMETABLE] the parse worker failed', err);
    reply = { ok: false };
  }
  self.postMessage(reply);
};
