/**
 * SAVING ONE OF THE MEMBER'S REELS BEFORE THE SERVER DELETES IT (C6).
 *
 * The video is read out of the app's media cache (decrypted with the key of the ref the viewer's player already holds),
 * then given to the phone's gallery (`tauri-plugin-gallery`) or, on the web and the desktop app,
 * to the browser's download / the save dialog (`saveBlobAs`). A reel is the fragmented H.264/AAC MP4
 * every reel was prepared into (C3), which both Photos and Android's gallery play. A FEED VIDEO
 * shown in the viewer (owner, 2026-11-06) keeps the type it was uploaded with - mp4, mov, webm -
 * and is saved under that extension and mime, never relabelled an MP4.
 */
import type { MediaRef } from '$lib/media';
import type { PostMediaRef } from '$lib/posts/api';
import {
  acquireDecryptedMediaBlobUrl,
  releaseDecryptedMediaBlobUrl,
} from '$lib/utils/mediaBlobCache';
import { mediaUrl } from '$lib/utils/apiUrl';
import { saveBlobAs } from '$lib/utils/fileDownload';
import { toPortablePicture } from '$lib/utils/portablePicture';
import { isIosTauriRuntime } from '$lib/utils/appVersion';
import { GalleryError, hasNativeGallery, saveVideoToGallery } from './gallery';
import { fullScreenMediaKindOf, fullScreenMediaListOf } from './fullScreenPost';

/** What a save came to: in the gallery, refused gallery access, downloaded, or a dialog cancelled. */
export type ReelSaveOutcome = 'saved' | 'denied' | 'downloaded' | 'cancelled';

export interface SaveReelDeps {
  acquire: (ref: MediaRef, baseUrl: string) => Promise<string>;
  release: (ref: MediaRef) => void;
  readBlob: (url: string) => Promise<Blob>;
  hasNativeGallery: () => boolean;
  saveToGallery: (video: Blob, name: string, mime: string) => Promise<'saved' | 'denied'>;
  saveBlobAs: (blob: Blob, name: string) => Promise<boolean>;
  /** A still WebP photo becomes a JPEG or PNG for the save (owner, 2026-12-07). */
  portablePicture: (blob: Blob, name: string) => Promise<{ blob: Blob; fileName: string }>;
}

const defaultDeps: SaveReelDeps = {
  acquire: (ref, baseUrl) => acquireDecryptedMediaBlobUrl(ref, baseUrl),
  release: releaseDecryptedMediaBlobUrl,
  readBlob: async (url) => (await fetch(url)).blob(),
  hasNativeGallery,
  saveToGallery: saveVideoToGallery,
  saveBlobAs,
  portablePicture: toPortablePicture,
};

/** The container of a saved video: its file extension and the mime the platform is told. */
export interface SavedVideoType {
  ext: string;
  mime: string;
}

const MP4: SavedVideoType = { ext: 'mp4', mime: 'video/mp4' };

/**
 * The container a stored video was uploaded in, read from its `mimeType`: a mov stays a mov and a
 * webm a webm. Anything unnamed (or not a video) is an MP4, what every reel is.
 */
export function savedVideoType(mimeType: string | undefined): SavedVideoType {
  switch ((mimeType ?? '').split(';')[0].trim().toLowerCase()) {
    case 'video/quicktime':
      return { ext: 'mov', mime: 'video/quicktime' };
    case 'video/webm':
      return { ext: 'webm', mime: 'video/webm' };
    case 'video/x-m4v':
      return { ext: 'm4v', mime: 'video/x-m4v' };
    case 'video/3gpp':
      return { ext: '3gp', mime: 'video/3gpp' };
    default:
      return MP4;
  }
}

/**
 * The video a save takes: the media at `mediaIndex` - the visible one of a carousel page (owner,
 * 2026-11-06) - else the first, a reel's one video.
 */
export function savedMediaOf(
  reel: Pick<SaveableReel, 'media' | 'images' | 'mediaIndex'>
): PostMediaRef | undefined {
  return fullScreenMediaListOf(reel)[reel.mediaIndex ?? 0];
}

/**
 * The file a saved PICTURE gets: the name it was posted under when it has one (what the media
 * viewer's Download always offered), else its day, a short id and its place, with the extension its
 * mime names.
 */
export function pictureFileName(
  reel: Pick<SaveableReel, 'id' | 'createdAt' | 'media' | 'images' | 'mediaIndex'>
): string {
  const ref = savedMediaOf(reel);
  if (ref?.fileName) return ref.fileName;
  const ext = PICTURE_EXTENSIONS[(ref?.mimeType ?? '').split(';')[0].trim().toLowerCase()] ?? 'jpg';
  const place = reel.mediaIndex !== undefined ? `-${reel.mediaIndex + 1}` : '';
  return `canari-photo-${reel.createdAt.slice(0, 10)}-${reel.id.slice(0, 8)}${place}.${ext}`;
}

const PICTURE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

/**
 * Whether the platform's gallery can take this video. Photos on iOS reads no WebM; everything else
 * (Android's gallery, the browser's download) takes what it is given. The rail hides the save for a
 * video this says no to, rather than offering a save that fails.
 */
export function canSaveVideo(
  reel: Pick<SaveableReel, 'media' | 'images' | 'mediaIndex'>,
  iosApp: boolean = isIosTauriRuntime()
): boolean {
  return !(iosApp && savedVideoType(savedMediaOf(reel)?.mimeType).ext === 'webm');
}

/**
 * The file name a saved video gets: its day and a short id, so two of one day differ. A reel is
 * `canari-reel-...`; a feed post of one video (`kind: 'post'`) is not a reel and is not called one.
 * A video of a carousel carries its 1-based place in the post, so two videos of one post differ.
 */
export function reelFileName(
  reel: Pick<SaveableReel, 'id' | 'createdAt' | 'kind' | 'media' | 'images' | 'mediaIndex'>
): string {
  const day = reel.createdAt.slice(0, 10);
  const what = reel.kind === 'post' ? 'video' : 'reel';
  const place = reel.mediaIndex !== undefined ? `-${reel.mediaIndex + 1}` : '';
  return `canari-${what}-${day}-${reel.id.slice(0, 8)}${place}.${savedVideoType(savedMediaOf(reel)?.mimeType).ext}`;
}

/**
 * What a save needs of a reel: an id and a day for the file name, and its video with its key. A
 * feed reel, one of the member's own and a reel received in a conversation all have them.
 *
 * THE VIDEO IS READ AS THE VIEWER READS IT (`fullScreenMediaListOf`): `media`, or `images` from a server
 * older than the rename. Reading `media[0]` alone threw `media is undefined` on a row that carried
 * only `images` - the viewer played it, the save button crashed on it.
 */
export interface SaveableReel {
  id: string;
  /** ISO date; its day names the saved file. */
  createdAt: string;
  /** The first of `media` (else of `images`) is the video, with its key. */
  media?: PostMediaRef[];
  images?: PostMediaRef[];
  /** `'post'` for a feed video shown in the viewer; absent (a reel in a conversation) or `'reel'` is a reel. */
  kind?: string;
  /** On a carousel page: the visible media, the one saved. Absent: the first, a reel's one video. */
  mediaIndex?: number;
}

/** Saves a reel - ANY reel the member can watch, public or not. @throws {GalleryError} when it cannot be saved. */
export async function saveReel(
  reel: SaveableReel,
  deps: SaveReelDeps = defaultDeps
): Promise<ReelSaveOutcome> {
  const ref = savedMediaOf(reel);
  if (!ref) throw new GalleryError('failed', `reel ${reel.id} carries no video`);
  // A PICTURE (owner, 2026-11-26: the viewer that replaced `MediaLightbox` keeps its Download) goes
  // through the same `saveBlobAs` the lightbox's Download did, under its own name; only a video has
  // the phone's gallery path.
  const picture = fullScreenMediaKindOf(ref) === 'photo';
  const name = picture ? pictureFileName(reel) : reelFileName(reel);
  const { mime } = savedVideoType(ref.mimeType);
  console.debug(`[reel-save] ${reel.id} as ${name} (${picture ? 'picture' : mime})`);
  const url = await deps.acquire(ref, mediaUrl());
  try {
    const blob = await deps.readBlob(url);
    if (!picture && deps.hasNativeGallery()) {
      return await deps.saveToGallery(blob, name, mime);
    }
    if (picture) {
      // Throws a PortablePictureError (logged where it happens); the save button reports it as any
      // failed save. The stored WebP is never the fallback.
      const portable = await deps.portablePicture(blob, name);
      return (await deps.saveBlobAs(portable.blob, portable.fileName)) ? 'downloaded' : 'cancelled';
    }
    return (await deps.saveBlobAs(blob, name)) ? 'downloaded' : 'cancelled';
  } finally {
    deps.release(ref);
  }
}
