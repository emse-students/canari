/**
 * The voice-note encode benchmark: a speech clip is played into the SAME MediaRecorder call the
 * recorder makes (`VoiceRecorder.svelte`), in a headless Chrome, once per codec and bitrate; each
 * recording is written out for `score.py` (STOI and a log-spectral distance against the source).
 * Results and limits: docs/wiki/decisions/2026-12-22/image-and-voice-encode-quality.md.
 *
 *   bun tools/voice-encode-quality/bench.mjs --audio F:/scratch/aud --work F:/scratch/work
 *
 * `--audio` holds `speech.wav` (mono, 48 kHz, freely licensed speech, never a user's recording).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchChrome } from "../headless-chrome/chrome.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const audioDir = opt("--audio");
const work = opt("--work");
if (!audioDir || !work) throw new Error("--audio and --work are required");
mkdirSync(join(work, "rec"), { recursive: true });

/** What to record: the container the recorder prefers (AAC) and the Opus one, at speech rates. */
const AAC = ["audio/mp4;codecs=mp4a.40.2"];
const OPUS = ["audio/webm;codecs=opus"];
const RATES = [0, 16000, 24000, 32000, 48000, 64000, 96000, 128000];
const jobs = [...AAC.map((m) => [m, "aac"]), ...OPUS.map((m) => [m, "opus"])].flatMap(([m, n]) =>
  RATES.map((bps) => ({ mimeType: m, name: n, bps })),
);

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const path = new URL(req.url).pathname;
    return new Response(
      path.startsWith("/aud/")
        ? Bun.file(join(audioDir, path.slice(5)))
        : Bun.file(join(import.meta.dir, "page", "index.html")),
    );
  },
});
const live = new Set();
const side = await launchChrome({
  name: "voice-encode-quality",
  profile: join(work, "profile"),
  url: `http://127.0.0.1:${server.port}/`,
  readyTitle: "ready",
  live,
  answerMs: 180_000,
});
const out = [];
try {
  for (const job of jobs) {
    const r = await side.cdp.eval(`record(${JSON.stringify({ mimeType: job.mimeType, bps: job.bps })})`);
    if (!r.supported) {
      console.log(`${job.name} @${job.bps}: not supported`);
      continue;
    }
    const file = `${job.name}-${job.bps}.${job.name === "aac" ? "m4a" : "webm"}`;
    writeFileSync(join(work, "rec", file), Buffer.from(r.b64, "base64"));
    out.push({ ...job, file, type: r.type, reportedBps: r.reportedBps, bytes: r.bytes, seconds: r.seconds });
    console.log(`${file}: ${r.type} reported ${r.reportedBps} bps, ${r.bytes} B over ${r.seconds.toFixed(1)} s = ${((r.bytes * 8) / r.seconds / 1000).toFixed(1)} kb/s`);
  }
} finally {
  for (const s of live) s.proc.kill();
  await Promise.all([...live].map((s) => s.exited));
  server.stop(true);
}
writeFileSync(join(work, "rec.json"), JSON.stringify(out, null, 1));
process.exit(0);
