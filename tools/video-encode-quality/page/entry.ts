/**
 * The page the encode-quality benchmark drives: it converts one source clip with the app's OWN
 * video conversion options (`videoConversionOptions`, imported, not copied) for a given tuning and
 * bitrate, and posts the fragmented MP4 back to the harness, which scores it.
 */
import * as mb from "mediabunny";
import {
  VIDEO_ENCODER_TUNING,
  videoConversionOptions,
  type VideoEncoderTuning,
} from "../../../frontend/src/lib/video/videoEncoderTuning";
import { VIDEO_FRAME_RATE } from "../../../frontend/src/lib/video/videoEncodingPlan";

/** One encode: which clip, which tuning, which video bitrate, where the harness wants the bytes. */
interface Job {
  clip: string;
  tuning: Partial<VideoEncoderTuning>;
  videoBitrate: number;
  out: string;
}

/** Runs one job; resolves with what the encoder actually accepted, for the log. */
async function encode(job: Job) {
  const blob = await (await fetch(`/src/${job.clip}`)).blob();
  const input = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error("no video track");
  const width = await track.getDisplayWidth();
  const height = await track.getDisplayHeight();
  const output = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: "fragmented" }),
    target: new mb.BufferTarget(),
  });
  let encoderConfig: unknown = null;
  const options = videoConversionOptions(
    mb,
    { width, height, reduced: false, videoBitrate: job.videoBitrate, frameRate: VIDEO_FRAME_RATE },
    { ...VIDEO_ENCODER_TUNING, ...job.tuning },
  );
  const conversion = await mb.Conversion.init({
    input,
    output,
    tracks: "primary",
    showWarnings: false,
    video: { ...options, onEncoderConfig: (c: unknown) => (encoderConfig = c) },
    audio: { discard: true },
  });
  if (!conversion.isValid)
    throw new Error(
      `invalid conversion: ${JSON.stringify(conversion.discardedTracks.map((d) => d.reason))}`,
    );
  await conversion.execute();
  const bytes = (output.target as InstanceType<typeof mb.BufferTarget>).buffer;
  if (!bytes) throw new Error("the muxer produced no bytes");
  const res = await fetch(`/out/${job.out}`, { method: "POST", body: bytes });
  if (!res.ok) throw new Error(`the harness refused the output: ${res.status}`);
  return { bytes: bytes.byteLength, encoderConfig };
}

(globalThis as unknown as { encode: typeof encode }).encode = encode;
document.title = "ready";
