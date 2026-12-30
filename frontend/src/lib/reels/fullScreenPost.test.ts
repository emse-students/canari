/**
 * Which rows the CanaReels viewer draws as a full-screen page. The cases are the server's
 * (`apps/social-service/src/posts/full-screen-post-sql.integration.spec.ts`), so the client and the
 * SQL read one row the same way.
 */
import { describe, expect, it } from 'vitest';
import type { PostEntity, PostMediaRef } from '$lib/posts/api';
import {
  CAROUSEL_MAX_MEDIA,
  fullScreenMediaKindOf,
  fullScreenMediaListOf,
  fullScreenMediaOf,
  fullScreenFilesOf,
  isLandscapeVideo,
  visibleMediaOf,
  fullScreenPageOf,
  viewerPageOf,
  viewerPostOf,
} from './fullScreenPost';

const picture = { type: 'image', mediaId: 'p', mimeType: 'image/webp' } as PostMediaRef;
const video = { type: 'video', mediaId: 'v', mimeType: 'video/mp4' } as PostMediaRef;
const fileRef = { type: 'file', mediaId: 'f', mimeType: 'text/html' } as PostMediaRef;
const audioRef = { type: 'audio', mediaId: 'a', mimeType: 'audio/ogg' } as PostMediaRef;

function post(fields: Partial<PostEntity>): PostEntity {
  return { kind: 'post', media: [], polls: [], ...fields } as PostEntity;
}

describe('fullScreenPageOf', () => {
  it('draws a reel as a reel page', () => {
    expect(fullScreenPageOf(post({ kind: 'reel', media: [video] }))).toBe('reel');
  });

  it('draws a post of exactly one picture as a photo page', () => {
    expect(fullScreenPageOf(post({ media: [picture] }))).toBe('photo');
  });

  it("reads a legacy row's picture from its mime type", () => {
    const legacy = { mediaId: 'l', mimeType: 'image/jpeg' } as PostMediaRef;
    expect(fullScreenPageOf(post({ media: [legacy] }))).toBe('photo');
  });

  it('keeps a picture with a caption that carries no link', () => {
    expect(fullScreenPageOf(post({ media: [picture], markdown: 'Soiree au foyer' }))).toBe('photo');
  });

  it('draws a post of exactly one video, outside a reel, as a reel page', () => {
    expect(fullScreenPageOf(post({ media: [video] }))).toBe('reel');
  });

  it("reads a legacy row's video from its mime type", () => {
    const legacy = { mediaId: 'l', mimeType: 'video/quicktime' } as PostMediaRef;
    expect(fullScreenPageOf(post({ media: [legacy] }))).toBe('reel');
  });

  it('keeps a video with a caption that carries no link', () => {
    expect(fullScreenPageOf(post({ media: [video], markdown: 'Soiree au foyer' }))).toBe('reel');
  });

  it('keeps a post with a link in its text (owner, 2026-11-06): the caption draws the link', () => {
    const markdown = 'voir https://example.org';
    expect(fullScreenPageOf(post({ media: [picture], markdown }))).toBe('photo');
    expect(fullScreenPageOf(post({ media: [video], markdown }))).toBe('reel');
    expect(fullScreenPageOf(post({ media: [picture, video], markdown }))).toBe('carousel');
  });

  it('reads `images` from a server older than the rename', () => {
    expect(fullScreenPageOf(post({ media: undefined, images: [picture] }))).toBe('photo');
  });

  it.each([
    ['a video and a picture', [video, picture]],
    ['two videos', [video, video]],
    ['two pictures', [picture, picture]],
    ['ten media, the cap', Array.from({ length: CAROUSEL_MAX_MEDIA }, () => picture)],
    [
      'legacy rows typed by their mime alone',
      [
        { mediaId: 'a', mimeType: 'image/png' },
        { mediaId: 'b', mimeType: 'video/mp4' },
      ] as PostMediaRef[],
    ],
  ])('draws %s as a carousel page', (_label, media) => {
    expect(fullScreenPageOf(post({ media, markdown: 'Soiree au foyer' }))).toBe('carousel');
  });

  it.each([
    ['eleven media', { media: Array.from({ length: CAROUSEL_MAX_MEDIA + 1 }, () => picture) }],
    [
      'a carousel with a poll',
      { media: [picture, video], polls: [{ id: 'q' }] as PostEntity['polls'] },
    ],
    [
      'a carousel with a form',
      { media: [picture, video], forms: [{ id: 'f' }] as PostEntity['forms'] },
    ],
    ['a carousel with an attached form', { media: [picture, video], attachedFormId: 'form-1' }],
    ['a carousel with a linked event', { media: [picture, video], linkedCalendarEventId: 'ev-1' }],
    ['a video with a poll', { media: [video], polls: [{ id: 'q' }] as PostEntity['polls'] }],
    ['a video with an attached form', { media: [video], attachedFormId: 'form-1' }],
    ['a video with a linked event', { media: [video], linkedCalendarEventId: 'ev-1' }],
    [
      'a file',
      { media: [{ type: 'file', mediaId: 'f', mimeType: 'application/pdf' } as PostMediaRef] },
    ],
    [
      'files and audio alone',
      {
        media: [
          { type: 'file', mediaId: 'f', mimeType: 'text/html' } as PostMediaRef,
          { type: 'audio', mediaId: 'a', mimeType: 'audio/ogg' } as PostMediaRef,
        ],
      },
    ],
    [
      'a picture and files past the cap in total',
      { media: [picture, ...Array.from({ length: CAROUSEL_MAX_MEDIA }, () => fileRef)] },
    ],
    [
      'a video, a file and a poll',
      { media: [video, fileRef], polls: [{ id: 'q' }] as PostEntity['polls'] },
    ],
    ['text alone', { media: [] }],
    ['a picture with a poll', { media: [picture], polls: [{ id: 'q' }] as PostEntity['polls'] }],
    ['a picture with a form', { media: [picture], forms: [{ id: 'f' }] as PostEntity['forms'] }],
    ['a picture with an attached form', { media: [picture], attachedFormId: 'form-1' }],
    ['a picture with a linked event', { media: [picture], linkedCalendarEventId: 'ev-1' }],
  ])('keeps %s out', (_label, fields) => {
    expect(fullScreenPageOf(post(fields as Partial<PostEntity>))).toBeNull();
  });
});

describe('files among the media (owner, 2026-12-30: full-screen media, files as chips)', () => {
  it('draws a video and a file as a reel page, the file a chip', () => {
    const p = post({ media: [video, fileRef], markdown: 'stats' });
    expect(fullScreenPageOf(p)).toBe('reel');
    expect(fullScreenMediaOf(p)).toBe(video);
    expect(fullScreenMediaListOf(p)).toEqual([video]);
    expect(fullScreenFilesOf(p)).toEqual([fileRef]);
  });

  it('draws a picture and an audio as a photo page', () => {
    expect(fullScreenPageOf(post({ media: [audioRef, picture] }))).toBe('photo');
  });

  it('draws two visuals and a file as a carousel of the two, files out of the order', () => {
    const p = post({ media: [picture, fileRef, video] });
    expect(fullScreenPageOf(p)).toBe('carousel');
    expect(fullScreenMediaListOf(p)).toEqual([picture, video]);
    expect(visibleMediaOf(p, 1)).toBe(video);
    expect(fullScreenFilesOf(p)).toEqual([fileRef]);
  });

  it('counts the files in the cap: ten attachments in all', () => {
    const ten = [picture, ...Array.from({ length: CAROUSEL_MAX_MEDIA - 1 }, () => fileRef)];
    expect(fullScreenPageOf(post({ media: ten }))).toBe('photo');
  });

  it('reads an untyped item with no mime as a file, never throws (the server integration case)', () => {
    const untyped = { mediaId: 'x' } as PostMediaRef;
    const p = post({ media: [picture, untyped] });
    expect(fullScreenMediaKindOf(untyped)).toBeNull();
    expect(fullScreenPageOf(p)).toBe('photo');
    expect(fullScreenMediaListOf(p)).toEqual([picture]);
    expect(fullScreenFilesOf(p)).toEqual([untyped]);
  });

  it('has no chips for a post of pictures and videos', () => {
    expect(fullScreenFilesOf(post({ media: [picture, video] }))).toEqual([]);
  });
});

describe('fullScreenMediaOf', () => {
  it('is the one attachment', () => {
    expect(fullScreenMediaOf(post({ media: [picture] }))).toBe(picture);
  });
});

describe('fullScreenMediaOf for a post of one video', () => {
  it('is the video, which the save button reads from `media[0]`', () => {
    expect(fullScreenMediaOf(post({ media: [video] }))).toBe(video);
  });
});

describe('the media of a carousel page', () => {
  it('lists every media in the post order', () => {
    expect(fullScreenMediaListOf(post({ media: [video, picture] }))).toEqual([video, picture]);
    expect(fullScreenMediaListOf(post({ media: undefined, images: [picture] }))).toEqual([picture]);
  });

  it('draws a picture as a photo, a video with its player, anything else not at all', () => {
    expect(fullScreenMediaKindOf(picture)).toBe('photo');
    expect(fullScreenMediaKindOf(video)).toBe('video');
    expect(
      fullScreenMediaKindOf({ type: 'file', mediaId: 'f', mimeType: 'x/y' } as PostMediaRef)
    ).toBeNull();
  });
});

describe('fullScreenPageOf - a live replay', () => {
  it('is a replay page, with no media of its own', () => {
    expect(fullScreenPageOf(post({ kind: 'replay', media: [] }))).toBe('replay');
  });
  it('is a replay page whatever else the row carries', () => {
    expect(fullScreenPageOf(post({ kind: 'replay', media: [video, video, picture] }))).toBe(
      'replay'
    );
  });
});

describe('isLandscapeVideo and visibleMediaOf (the pager turns over a landscape video only)', () => {
  const ref = (type: 'video' | 'image', width?: number, height?: number) =>
    ({
      type,
      mediaId: 'm',
      key: 'k',
      iv: 'i',
      mimeType: `${type}/x`,
      size: 1,
      width,
      height,
    }) as PostMediaRef;

  it('is true for a video wider than tall only', () => {
    expect(isLandscapeVideo(ref('video', 1920, 1080))).toBe(true);
    expect(isLandscapeVideo(ref('video', 1080, 1920))).toBe(false);
    expect(isLandscapeVideo(ref('video', 1000, 1000))).toBe(false);
  });

  it('is false for a photo, an unmeasured video and nothing', () => {
    expect(isLandscapeVideo(ref('image', 1920, 1080))).toBe(false);
    expect(isLandscapeVideo(ref('video'))).toBe(false);
    expect(isLandscapeVideo(undefined)).toBe(false);
  });

  it('picks the visible media of a carousel, clamped to its ends', () => {
    const media = [ref('image', 1, 1), ref('video', 16, 9)];
    expect(visibleMediaOf({ media }, 1)).toBe(media[1]);
    expect(visibleMediaOf({ media }, 9)).toBe(media[1]);
    expect(visibleMediaOf({ media }, -1)).toBe(media[0]);
    expect(visibleMediaOf(undefined, 0)).toBeUndefined();
  });
});

describe('viewerPostOf - one viewer for every post (owner, 2026-11-26)', () => {
  const file = { type: 'file', mediaId: 'f', mimeType: 'application/pdf' } as PostMediaRef;

  it('hands a post the page rule accepts back as the very same object', () => {
    const p = post({ media: [picture, video] });
    expect(viewerPostOf(p)).toBe(p);
  });

  it('hands a post of a video and a file back as the very same object', () => {
    const p = post({ media: [video, file] });
    expect(viewerPostOf(p)).toBe(p);
  });

  it('keeps only the pictures and videos, in order, and drops what a page cannot draw', () => {
    const p = post({
      media: [picture, file, video],
      polls: [{ id: 'q' } as never],
      linkedCalendarEventId: 'e',
    });
    const v = viewerPostOf(p)!;
    expect(v.media).toEqual([picture, video]);
    expect(v.polls).toEqual([]);
    expect(v.linkedCalendarEventId).toBeUndefined();
    expect(viewerPageOf(v)).toBe('carousel');
  });

  it('draws more than ten pictures as a carousel, which the server list never serves', () => {
    const many = Array.from({ length: CAROUSEL_MAX_MEDIA + 2 }, () => picture);
    expect(fullScreenPageOf(post({ media: many }))).toBeNull();
    const v = viewerPostOf(post({ media: many }))!;
    expect(v.media).toHaveLength(CAROUSEL_MAX_MEDIA + 2);
    expect(viewerPageOf(v)).toBe('carousel');
  });

  it('is null for a post with no picture and no video', () => {
    expect(viewerPostOf(post({ media: [file] }))).toBeNull();
    expect(viewerPostOf(post({ media: [] }))).toBeNull();
  });
});
