/**
 * The video encode-quality benchmark: encodes reference clips through the app's OWN conversion
 * options (`videoConversionOptions`, in a headless Chrome - the engine the web and both phones'
 * WebViews share), scores each output against its source with ffmpeg's libvmaf, and prints the
 * score each variant reaches at EQUAL SIZE. Read the results and their limits in
 * docs/wiki/frontend/video-preparation.md#encoder-tuning-measured-2026-12-16.
 *
 *   bun tools/video-encode-quality/bench.mjs                         # every clip, every variant
 *   bun tools/video-encode-quality/bench.mjs --only dark,detail --variants kf1,kf2,kf3
 *   bun tools/video-encode-quality/bench.mjs --work F:/scratch/venc --json result.json
 *
 * Needs ffmpeg with libvmaf, ffprobe, a Chrome, and a network the first time (the two real clips
 * are downloaded once into `--work`; nothing here is a user's media). The synthetic clips are made
 * by ffmpeg. The encoder is whatever this Chrome picks (a desktop hardware or software H.264
 * encoder): an option's EFFECT is measured here, a phone's encoder still owes its own reading.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchChrome } from "../headless-chrome/chrome.mjs";
import { keyFrameStats, scoreAtBytes, vmafSummary } from "./lib.mjs";

const here = import.meta.dir;
const frontend = join(here, "..", "..", "frontend");

/**
 * The reference clips, 10 s of 1280x720 at 30 fps each. `bbb` and `sintel` are the Blender
 * Foundation's open movies (CC-BY 3.0, (c) Blender Foundation | www.blender.org), the first full
 * of foliage and fur, the second of snow and mixed light; `detail` and `dark` are made by ffmpeg:
 * a fractal zoom (all fine detail, constant motion) and a dim moving gradient with light grain
 * (the banding and blocking that shadows show).
 */
export const CLIPS = {
  bbb: {
    url: "https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_5MB.mp4",
  },
  sintel: { url: "https://test-videos.co.uk/vids/sintel/mp4/h264/720/Sintel_720_10s_5MB.mp4" },
  detail: { lavfi: "mandelbrot=s=1280x720:r=30:maxiter=400:start_scale=3:end_scale=0.002" },
  dark: {
    lavfi:
      "gradients=s=1280x720:r=30:c0=0x04060c:c1=0x1c2436:c2=0x0a0c10:c3=0x182030:nb_colors=4:speed=0.04," +
      "noise=c0s=1:c0f=t+u",
  },
};

/** The video bitrates every variant is encoded at: its rate-distortion curve. */
export const BITRATES = [1_200_000, 1_600_000, 2_000_000, 2_600_000, 3_400_000];
/** The bitrate whose size every other variant is compared at. */
export const REFERENCE_BITRATE = 2_000_000;

/** The variants: a name and the tuning it overrides on the app's default. */
export const VARIANTS = {
  kf2: {},
  kf1: { keyFrameInterval: 1 },
  kf3: { keyFrameInterval: 3 },
  kf5: { keyFrameInterval: 5 },
  constant: { bitrateMode: "constant" },
  realtime: { latencyMode: "realtime" },
  quality: { latencyMode: "quality" },
  software: { hardwareAcceleration: "prefer-software" },
  hardware: { hardwareAcceleration: "prefer-hardware" },
  detail: { contentHint: "detail" },
  motion: { contentHint: "motion" },
  high40: { fullCodecString: "avc1.640028" },
  main31: { fullCodecString: "avc1.4d001f" },
  baseline31: { fullCodecString: "avc1.42001f" },
};

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0)
    throw new Error(`${cmd} ${args.slice(0, 4).join(" ")} failed:\n${r.stderr.slice(-2000)}`);
  return r;
}

/** Makes `work/<name>.mp4` once: a download, or an ffmpeg synthesis, normalised to 720p30 High. */
async function ensureClip(work, name) {
  const file = join(work, `${name}.mp4`);
  if (existsSync(file)) return file;
  const spec = CLIPS[name];
  const encode = ["-c:v", "libx264", "-preset", "slow", "-crf", "8", "-pix_fmt", "yuv420p", "-an"];
  if (spec.url) {
    const raw = join(work, `${name}.raw.mp4`);
    const res = await fetch(spec.url);
    if (!res.ok) throw new Error(`${spec.url}: ${res.status}`);
    writeFileSync(raw, Buffer.from(await res.arrayBuffer()));
    // Trimmed to 10 s and brought to 720p30 so every clip is judged on the same grid.
    run("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      raw,
      "-t",
      "10",
      "-vf",
      "scale=1280:720,fps=30",
      ...encode,
      file,
    ]);
    rmSync(raw);
  } else {
    run("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      spec.lavfi,
      "-t",
      "10",
      ...encode,
      file,
    ]);
  }
  return file;
}

/** libvmaf of `dist` against `ref`, both put on the same 30 fps grid; the log is JSON in `work`. */
function vmaf(work, ref, dist, tag) {
  const prep = (i) => `[${i}:v]fps=30,setpts=PTS-STARTPTS,format=yuv420p`;
  run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      dist,
      "-i",
      ref,
      "-lavfi",
      `${prep(0)}[d];${prep(1)}[r];[d][r]libvmaf=log_fmt=json:log_path=${tag}.json:n_threads=8:n_subsample=2`,
      "-f",
      "null",
      "-",
    ],
    work,
  );
  const summary = vmafSummary(JSON.parse(readFileSync(join(work, `${tag}.json`), "utf8")));
  rmSync(join(work, `${tag}.json`));
  return summary;
}

function probeKeys(file) {
  const r = run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "packet=pts_time,flags",
    "-of",
    "json",
    file,
  ]);
  return keyFrameStats(JSON.parse(r.stdout).packets);
}

const args = process.argv.slice(2);
const opt = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const work = opt("--work") ?? join(tmpdir(), "video-encode-quality");
const clips = (opt("--only") ?? Object.keys(CLIPS).join(",")).split(",");
const variants = (opt("--variants") ?? Object.keys(VARIANTS).join(",")).split(",");
const rates = (opt("--rates") ?? BITRATES.join(",")).split(",").map(Number);
mkdirSync(join(work, "out"), { recursive: true });

console.log(`[bench] work dir ${work}; clips ${clips}; variants ${variants}; rates ${rates}`);
for (const c of clips) await ensureClip(work, c);

// The page imports `mediabunny` bare; it resolves to the frontend's own install (the version the
// app ships), the same way the A/V sync rig does it.
const mbDir = join(frontend, "node_modules", "mediabunny");
const mbEntry = join(
  mbDir,
  JSON.parse(readFileSync(join(mbDir, "package.json"), "utf8")).exports["."].browser.import,
);
const www = join(work, "www");
rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
const built = await Bun.build({
  entrypoints: [join(here, "page", "entry.ts")],
  outdir: www,
  target: "browser",
  splitting: true,
  plugins: [
    {
      name: "frontend-mediabunny",
      setup: (b) => b.onResolve({ filter: /^mediabunny$/ }, () => ({ path: mbEntry })),
    },
  ],
});
if (!built.success) {
  console.error(built.logs.join("\n"));
  process.exit(1);
}
writeFileSync(
  join(www, "index.html"),
  '<!doctype html><meta charset="utf-8"><script type="module" src="/entry.js"></script>',
);

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path.startsWith("/out/")) {
      writeFileSync(join(work, "out", path.slice(5)), Buffer.from(await req.arrayBuffer()));
      return new Response("ok");
    }
    const file =
      path === "/"
        ? join(www, "index.html")
        : path.startsWith("/src/")
          ? join(work, path.slice(5))
          : join(www, path.slice(1));
    if (!existsSync(file)) return new Response("not found", { status: 404 });
    const type = file.endsWith(".js")
      ? "text/javascript"
      : file.endsWith(".mp4")
        ? "video/mp4"
        : "text/html";
    return new Response(readFileSync(file), { headers: { "content-type": type } });
  },
});

const live = new Set();
const results = [];
try {
  const side = await launchChrome({
    chrome: opt("--chrome"),
    name: "encode-quality",
    profile: join(work, "profile"),
    url: `http://127.0.0.1:${server.port}/`,
    readyTitle: "ready",
    live,
    answerMs: 600_000,
  });
  for (const clip of clips) {
    for (const variant of variants) {
      for (const rate of rates) {
        const out = `${clip}-${variant}-${rate}.mp4`;
        const job = { clip: `${clip}.mp4`, tuning: VARIANTS[variant], videoBitrate: rate, out };
        try {
          const r = await side.cdp.eval(`encode(${JSON.stringify(job)})`);
          const score = vmaf(work, join(work, `${clip}.mp4`), join(work, "out", out), out);
          const keys = probeKeys(join(work, "out", out));
          results.push({
            clip,
            variant,
            rate,
            bytes: r.bytes,
            ...score,
            keys,
            config: r.encoderConfig,
          });
          console.log(
            `${clip} ${variant} @${rate / 1000} kb/s: ${r.bytes} B, VMAF mean ${score.mean.toFixed(2)} p5 ${score.p5.toFixed(2)}, ${keys.count} key frames`,
          );
        } catch (e) {
          console.log(`${clip} ${variant} @${rate}: FAILED ${e.message}`);
        }
        if (!args.includes("--keep")) rmSync(join(work, "out", out), { force: true });
      }
    }
  }
} finally {
  for (const s of live) s.proc.kill();
  await Promise.all([...live].map((s) => s.exited));
  server.stop(true);
}

// The table: each variant's score at the size the reference variant (kf2) reaches at REFERENCE_BITRATE.
console.log(
  "\n| clip | variant | bytes at ref rate | VMAF mean @ equal size | VMAF p5 @ equal size | key frames |",
);
console.log("| --- | --- | --- | --- | --- | --- |");
const table = [];
for (const clip of clips) {
  const base = results.find(
    (r) => r.clip === clip && r.variant === "kf2" && r.rate === REFERENCE_BITRATE,
  );
  if (!base) continue;
  for (const variant of variants) {
    const mine = results.filter((r) => r.clip === clip && r.variant === variant);
    const mean = scoreAtBytes(
      mine.map((r) => ({ bytes: r.bytes, score: r.mean })),
      base.bytes,
    );
    const p5 = scoreAtBytes(
      mine.map((r) => ({ bytes: r.bytes, score: r.p5 })),
      base.bytes,
    );
    const keys = mine.find((r) => r.rate === REFERENCE_BITRATE)?.keys.count;
    table.push({ clip, variant, bytes: base.bytes, mean, p5, keys });
    console.log(
      `| ${clip} | ${variant} | ${base.bytes} | ${mean?.toFixed(2) ?? "n/a"} | ${p5?.toFixed(2) ?? "n/a"} | ${keys ?? "-"} |`,
    );
  }
}
if (opt("--json")) writeFileSync(opt("--json"), JSON.stringify({ results, table }, null, 1));
process.exit(0);
