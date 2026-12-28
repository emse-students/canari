/// <reference types="jest" />
import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import {
  CallAnsweredBodyDto,
  CallPresenceBodyDto,
  EndRingBodyDto,
  InitiateCallBodyDto,
  RingGroupBodyDto,
} from './calls-bodies.dto';
import {
  SfuLeaveBodyDto,
  SfuOpenSessionBodyDto,
  SfuRenegotiateBodyDto,
  SfuTracksBodyDto,
} from './cloudflare-sfu-bodies.dto';

const sdp = { type: 'offer', sdp: 'v=0' };

const accepted: Array<[string, new () => object, Record<string, unknown>]> = [
  ['initiate', InitiateCallBodyDto, { groupId: 'g', video: true, groupCallVersion: 2 }],
  ['ring', RingGroupBodyDto, { groupId: 'g', callId: 'c', hasVideo: false }],
  ['ring-end', EndRingBodyDto, { groupId: 'g', callId: 'c', reason: 'ended' }],
  // The native answer (Android and iOS) states the user and the device too.
  ['call-answered', CallAnsweredBodyDto, { userId: 'u', deviceId: 'd', groupId: 'g', callId: 'c' }],
  ['presence', CallPresenceBodyDto, { deviceId: 'd', active: true, callId: 'c', groupId: 'g' }],
  ['sfu session', SfuOpenSessionBodyDto, { roomId: 'r', roomToken: 't' }],
  [
    'sfu push',
    SfuTracksBodyDto,
    {
      roomId: 'r',
      sessionId: 's',
      sessionDescription: sdp,
      tracks: [{ location: 'local', mid: '0', trackName: 'audio' }],
    },
  ],
  [
    'sfu pull',
    SfuTracksBodyDto,
    {
      roomId: 'r',
      sessionId: 's',
      tracks: [{ location: 'remote', sessionId: 'x', trackName: 'audio' }],
    },
  ],
  [
    'sfu renegotiate',
    SfuRenegotiateBodyDto,
    { roomId: 'r', sessionId: 's', sessionDescription: sdp },
  ],
  ['sfu leave', SfuLeaveBodyDto, { roomId: 'r', sessionId: 's' }],
];

describe('call and SFU request bodies', () => {
  it.each(accepted)('%s: the real client shape is accepted, values kept', async (_n, cls, body) => {
    expect(await parseBody(cls as never, body)).toMatchObject(body);
  });

  it.each(accepted)('%s: a stray key is a 400', async (_n, cls, body) => {
    await expect(parseBody(cls as never, { ...body, extra: 1 })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('refuses a stray key inside an SFU session description and a track', async () => {
    await expect(
      parseBody(SfuRenegotiateBodyDto, { sessionDescription: { ...sdp, extra: 1 } })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(SfuTracksBodyDto, { tracks: [{ location: 'local', extra: 1 }] })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('caps the tracks, the SDP and the room token', async () => {
    const tracks = Array.from({ length: 33 }, () => ({ location: 'local' }));
    await expect(parseBody(SfuTracksBodyDto, { tracks })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(
      parseBody(SfuRenegotiateBodyDto, {
        sessionDescription: { type: 'answer', sdp: 'x'.repeat(70000) },
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(SfuOpenSessionBodyDto, { roomToken: 'x'.repeat(5000) })
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
