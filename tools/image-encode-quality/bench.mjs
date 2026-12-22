/**
 * The image encode-quality benchmark: the app's canvas path (`compressImage`) in a headless Chrome,
 * WebP and JPEG at several qualities and max dimensions, each decoded back and scored against the
 * lossless fit with ssimulacra2 and SSIM, then compared at EQUAL SIZE. Results and limits:
 * docs/wiki/decisions/2026-12-22/image-and-voice-encode-quality.md.
 *
 *   bun tools/image-encode-quality/bench.mjs --images F:/scratch/img --work F:/scratch/work --json out.json
 *
 * `--images` holds the freely licensed samples (never a user's media, never committed). Needs ffmpeg,
 * the `ssimulacra2` binary (libjxl) and a Chrome.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchChrome } from "../headless-chrome/chrome.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const imagesDir = opt("--images");
const work = opt("--work");
if (!imagesDir || !work) throw new Error("--images and --work are required");
mkdirSync(work, { recursive: true });
const QUALITIES = (opt("--q", "0.5,0.6,0.7,0.75,0.8,0.85,0.9,0.95")).split(",").map(Number);
const DIMS = (opt("--dims", "1280,1600,2048")).split(",").map(Number);
const TYPES = ["image/webp", "image/jpeg"];

const here = import.meta.dir;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const path = new URL(req.url).pathname;
    const file = path.startsWith("/img/")
      ? Bun.file(join(imagesDir, decodeURIComponent(path.slice(5))))
      : Bun.file(join(here, "page", "index.html"));
    return new Response(file);
  },
});

/** ssimulacra2 (higher is better, 100 = identical) and ffmpeg SSIM "All" of `dec` against `ref`. */
function score(ref, dec) {
  const s2 = spawnSync("ssimulacra2", [ref, dec], { encoding: "utf8" });
  const ssim = spawnSync("ffmpeg", ["-hide_banner", "-i", dec, "-i", ref, "-lavfi", "ssim", "-f", "null", "-"], {
    encoding: "utf8",
  });
  const m = /All:([0-9.]+)/.exec(ssim.stderr);
  return { s2: Number.parseFloat(s2.stdout), ssim: m ? Number(m[1]) : NaN };
}

const only = new RegExp(opt("--only", "."));
/** `--cross N`: also score every decode, upscaled to the N px box, against the N px lossless fit (what a screen sees at that size). */
const cross = Number(opt("--cross", 0));
const files = readdirSync(imagesDir).filter((f) => /\.(jpe?g|png)$/i.test(f) && only.test(f));
const live = new Set();
const results = [];
const side = await launchChrome({
  name: "image-encode-quality",
  profile: join(work, "profile"),
  url: `http://127.0.0.1:${server.port}/`,
  readyTitle: "ready",
  live,
  answerMs: 120_000,
});
try {
  for (const file of files) {
    for (const maxDim of DIMS) {
      const r = await side.cdp.eval(`ref(${JSON.stringify({ file, maxDim })})`);
      const refPath = join(work, "ref.png");
      writeFileSync(refPath, Buffer.from(r.png, "base64"));
      let crossRef = null;
      if (cross) {
        const c = await side.cdp.eval(`ref(${JSON.stringify({ file, maxDim: cross })})`);
        crossRef = { path: join(work, "cross.png"), width: c.width, height: c.height };
        writeFileSync(crossRef.path, Buffer.from(c.png, "base64"));
      }
      for (const type of TYPES) {
        for (const q of QUALITIES) {
          const e = await side.cdp.eval(`encode(${JSON.stringify({ file, maxDim, type, q })})`);
          const decPath = join(work, "dec.png");
          writeFileSync(decPath, Buffer.from(e.png, "base64"));
          const sc = score(refPath, decPath);
          if (crossRef) {
            const up = join(work, "up.png");
            spawnSync("ffmpeg", ["-v", "error", "-y", "-i", decPath, "-vf", `scale=${crossRef.width}:${crossRef.height}:flags=lanczos`, up]);
            sc.s2x = Number.parseFloat(spawnSync("ssimulacra2", [crossRef.path, up], { encoding: "utf8" }).stdout);
          }
          results.push({ file, maxDim, width: r.width, height: r.height, type, got: e.type, q, bytes: e.bytes, ...sc });
          console.log(`${file} ${r.width}x${r.height} ${type} q${q}: ${e.bytes} B ss2 ${sc.s2.toFixed(2)} ssim ${sc.ssim}`);
        }
      }
    }
  }
} finally {
  for (const s of live) s.proc.kill();
  await Promise.all([...live].map((s) => s.exited));
  server.stop(true);
}
writeFileSync(opt("--json", join(work, "result.json")), JSON.stringify({ results }, null, 1));
process.exit(0);
