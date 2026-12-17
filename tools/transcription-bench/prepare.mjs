// bun tools/transcription-bench/prepare.mjs --work <empty dir>
//
// Builds the bench's inputs in <work>: freely licensed French speech and the Whisper models.
//
//   MLS (Multilingual LibriSpeech, CC BY 4.0)  24 clips, audiobook reading, via the dataset viewer API
//   FLEURS (google/fleurs fr_fr, CC BY 4.0)    24 clips, read sentences, from the test archive
//   wav/        16 kHz mono, the clean reading
//   wav_opus/   the same clips through Opus at 24 kb/s (voip) and back: what a voice note went through
//   models/     the onnx-community Whisper models at the commits below, the q8 and fp16 files
//
// NEVER a user's voice note. Needs ffmpeg and tar on the PATH. Nothing is written outside <work>,
// and nothing in <work> is ever committed.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const at = process.argv.indexOf('--work');
const work = at === -1 ? null : process.argv[at + 1];
if (!work) {
  console.error('usage: bun tools/transcription-bench/prepare.mjs --work <empty dir>');
  process.exit(2);
}
const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
};
const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r;
};
for (const d of ['src', 'wav', 'wav_opus', 'fleurs']) mkdirSync(join(work, d), { recursive: true });
const meta = [];

// --- MLS: one row at a time through the dataset viewer (the audio URL is short-lived)
const MLS =
  'https://datasets-server.huggingface.co/rows?dataset=facebook/multilingual_librispeech&config=french&split=test';
for (let i = 0; i < 24; i++) {
  const offset = 40 + i * 97;
  const row = (await (await get(`${MLS}&offset=${offset}&length=1`)).json()).rows[0].row;
  const id = `mls_${String(offset).padStart(5, '0')}`;
  writeFileSync(
    join(work, 'src', `${id}.src`),
    Buffer.from(await (await get(row.audio[0].src)).arrayBuffer())
  );
  meta.push({ id, set: 'mls', ref: row.transcript, src: join(work, 'src', `${id}.src`) });
}

// --- FLEURS: the test archive (about 350 MB), 24 clips taken every 27th line
const FLEURS = 'https://huggingface.co/datasets/google/fleurs/resolve/main/data/fr_fr';
const tsv = (await (await get(`${FLEURS}/test.tsv`)).text())
  .split('\n')
  .filter(Boolean)
  .map((l) => l.split('\t'));
const picks = [];
for (let i = 3; i < tsv.length && picks.length < 24; i += 27) picks.push(tsv[i]);
writeFileSync(
  join(work, 'fleurs', 'test.tar.gz'),
  Buffer.from(await (await get(`${FLEURS}/audio/test.tar.gz`)).arrayBuffer())
);
writeFileSync(join(work, 'fleurs', 'pick.txt'), picks.map((p) => `test/${p[1]}`).join('\n'));
sh('tar', ['-xzf', 'test.tar.gz', '-T', 'pick.txt'], { cwd: join(work, 'fleurs') });
picks.forEach((p, i) => {
  const id = `fleurs_${String(i).padStart(2, '0')}`;
  meta.push({ id, set: 'fleurs', ref: p[2], src: join(work, 'fleurs', 'test', p[1]) });
});

// --- decode: clean and Opus-degraded
for (const clip of meta) {
  sh('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-i',
    clip.src,
    '-ac',
    '1',
    '-ar',
    '16000',
    join(work, 'wav', `${clip.id}.wav`),
  ]);
  const ogg = join(work, 'wav_opus', `${clip.id}.ogg`);
  sh('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-i',
    clip.src,
    '-ac',
    '1',
    '-ar',
    '48000',
    '-c:a',
    'libopus',
    '-b:a',
    '24k',
    '-application',
    'voip',
    ogg,
  ]);
  sh('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-i',
    ogg,
    '-ac',
    '1',
    '-ar',
    '16000',
    join(work, 'wav_opus', `${clip.id}.wav`),
  ]);
}
writeFileSync(
  join(work, 'meta.json'),
  JSON.stringify(
    meta.map(({ id, set, ref }) => ({ id, set, ref })),
    null,
    1
  )
);

// --- models: pinned commits, the files the runtime asks for
const MODELS = {
  'whisper-tiny': ['ff4177021cc41f7db950912b73ea4fdf7d01d8e7', ['quantized', 'fp16']],
  'whisper-base': ['27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c', ['quantized', 'fp16']],
  'whisper-small': ['36050c46d777d46dc4b5f43f6d90574fc38f8732', ['quantized']],
};
const ROOT = [
  'config.json',
  'generation_config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
];
for (const [name, [rev, variants]] of Object.entries(MODELS)) {
  const dir = join(work, 'models', 'onnx-community', name);
  mkdirSync(join(dir, 'onnx'), { recursive: true });
  const files = [
    ...ROOT,
    ...variants.flatMap((v) => [
      `onnx/encoder_model_${v}.onnx`,
      `onnx/decoder_model_merged_${v}.onnx`,
    ]),
  ];
  for (const f of files) {
    console.log('model', name, f);
    writeFileSync(
      join(dir, f),
      Buffer.from(
        await (
          await get(`https://huggingface.co/onnx-community/${name}/resolve/${rev}/${f}`)
        ).arrayBuffer()
      )
    );
  }
}
console.log('ready:', work, `(${meta.length} clips)`);
console.log(
  'next: bun tools/transcription-bench/server.mjs --work <dir>, then open http://127.0.0.1:8765/?model=whisper-base&dtype=q8'
);
