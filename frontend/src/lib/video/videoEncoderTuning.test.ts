import { describe, expect, it } from 'vitest';
import { VIDEO_ENCODER_TUNING, videoConversionOptions } from './videoEncoderTuning';
import { VIDEO_KEY_FRAME_INTERVAL, type VideoEncodingPlan } from './videoEncodingPlan';

class FakeQuality {
  constructor(public opts: { bitrate: number; bitrateMode: string }) {}
}
const mb = { Quality: FakeQuality } as never;
const plan = {
  width: 1280,
  height: 720,
  videoBitrate: 2_000_000,
  frameRate: 30,
} as VideoEncodingPlan;

describe('videoConversionOptions', () => {
  it('carries the plan and the tuning key frame interval to the encoder', () => {
    const o = videoConversionOptions(mb, plan) as Record<string, unknown>;
    // The measured value (docs/wiki/frontend/video-preparation.md#encoder-tuning-measured-2026-12-16).
    expect(o.keyFrameInterval).toBe(5);
    expect(o.keyFrameInterval).toBe(VIDEO_KEY_FRAME_INTERVAL);
    expect(o.keyFrameInterval).toBe(VIDEO_ENCODER_TUNING.keyFrameInterval);
    expect(o.width).toBe(1280);
    expect(o.height).toBe(720);
    expect(o.frameRate).toBe(30);
    expect((o.quality as FakeQuality).opts).toEqual({
      bitrate: 2_000_000,
      bitrateMode: VIDEO_ENCODER_TUNING.bitrateMode,
    });
  });

  it('adds an optional encoder key only when the tuning sets it', () => {
    const base = videoConversionOptions(mb, plan) as Record<string, unknown>;
    expect('latencyMode' in base).toBe(VIDEO_ENCODER_TUNING.latencyMode !== undefined);
    const o = videoConversionOptions(mb, plan, {
      keyFrameInterval: 3,
      bitrateMode: 'constant',
      latencyMode: 'quality',
    }) as Record<string, unknown>;
    expect(o.keyFrameInterval).toBe(3);
    expect(o.latencyMode).toBe('quality');
    expect('hardwareAcceleration' in o).toBe(false);
  });
});
