/**
 * WHAT A VIDEO MUST NOT CARRY WHEN IT LEAVES THE PHONE (owner, 2026-11-29; charter principle 1, "your
 * messages are yours").
 *
 * A phone's camera writes more than pictures into an MP4 or a MOV: where it was filmed (Android's
 * `moov/udta/(c)xyz` atom, the QuickTime `com.apple.quicktime.location.ISO6709` key in `moov/meta`),
 * the device (`(c)mak`, `(c)mod`, `com.apple.quicktime.model`), the software, and when (`mvhd`,
 * `tkhd` and `mdhd` creation times, the `(c)day` tag). `prepareVideoForUpload` re-encodes every
 * video, but the muxer it drives (mediabunny) COPIES the input's descriptive tags to the output by
 * default - raw ones included when both containers are MP4 - and stamps the headers with the time of
 * the encode. A re-encode alone therefore sent a gallery clip's GPS position on to every reader.
 *
 * Two halves, one per side of the muxer:
 *
 * - {@link strippedOutputTags} is what the conversion is TOLD to write: no tag at all, and a
 *   creation time of `null`, which mediabunny writes as 0 in every header;
 * - {@link metadataLeftIn} READS the finished container back and names anything descriptive still in
 *   it, so the writer refuses a file the muxer did not strip (a future mediabunny that writes a tag
 *   of its own) instead of trusting the option, and the tests read real bytes rather than the
 *   options they passed.
 */
import type { MetadataTags } from 'mediabunny';
import { childBoxes, type Box } from '$lib/utils/mp4Duration';

/**
 * The tags the conversion writes: none, and no creation time (mediabunny writes `null` as 0 in
 * `mvhd`, `tkhd` and `mdhd`; left undefined it writes the time of the encode). A fresh object per
 * call, because the conversion may delete keys from the object it is handed.
 */
export function strippedOutputTags(): MetadataTags {
  return { creationTime: null };
}

/**
 * Box types that only ever hold descriptive metadata in a file Canari writes: `udta` (user data,
 * where Android writes `(c)xyz`), `meta` (iTunes-style `ilst` or QuickTime `keys`, where iOS writes
 * its location and model), and `uuid` (where XMP lives). A fragmented MP4 needs none of them to play.
 */
const METADATA_BOXES = new Set(['udta', 'meta', 'uuid']);

/**
 * Pushes `path` onto `found` when the full box `box` (an `mvhd`, `tkhd` or `mdhd`) carries a
 * creation or modification time: both fields follow the 4-byte version/flags, 32 bits each at
 * version 0, 64 bits at version 1.
 */
function noteStamped(view: DataView, box: Box, path: string, found: string[]): void {
  if (box.body + 4 > box.end) return;
  const wide = view.getUint8(box.body) === 1;
  const at = box.body + 4;
  if (at + (wide ? 16 : 8) > box.end) return;
  const created = wide ? Number(view.getBigUint64(at)) : view.getUint32(at);
  const modified = wide ? Number(view.getBigUint64(at + 8)) : view.getUint32(at + 4);
  if (created !== 0 || modified !== 0) found.push(`${path} time`);
}

/**
 * Names every piece of descriptive metadata left in an MP4: a `udta`, `meta` or `uuid` box at the
 * top level, in the `moov` or in a `trak`, and a creation or modification time in a movie, track or
 * media header. Empty means the container carries the streams and their timing only.
 *
 * It reads the container's structure, never the codec payload: the H.264 and AAC bitstreams the
 * encoder wrote carry no position, device or date.
 *
 * @param bytes A whole MP4 (fragmented or not).
 * @returns The paths found, such as `moov/udta` or `moov/trak/tkhd time`; `[]` when clean.
 */
export function metadataLeftIn(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found: string[] = [];
  for (const box of childBoxes(view, 0, bytes.byteLength)) {
    if (METADATA_BOXES.has(box.type)) found.push(box.type);
    if (box.type !== 'moov') continue;
    for (const inMoov of childBoxes(view, box.body, box.end)) {
      if (METADATA_BOXES.has(inMoov.type)) found.push(`moov/${inMoov.type}`);
      else if (inMoov.type === 'mvhd') noteStamped(view, inMoov, 'moov/mvhd', found);
      else if (inMoov.type === 'trak') {
        for (const inTrak of childBoxes(view, inMoov.body, inMoov.end)) {
          if (METADATA_BOXES.has(inTrak.type)) found.push(`moov/trak/${inTrak.type}`);
          else if (inTrak.type === 'tkhd') noteStamped(view, inTrak, 'moov/trak/tkhd', found);
          else if (inTrak.type === 'mdia') {
            for (const inMdia of childBoxes(view, inTrak.body, inTrak.end)) {
              if (METADATA_BOXES.has(inMdia.type)) found.push(`moov/trak/mdia/${inMdia.type}`);
              else if (inMdia.type === 'mdhd') {
                noteStamped(view, inMdia, 'moov/trak/mdia/mdhd', found);
              }
            }
          }
        }
      }
    }
  }
  return found;
}
