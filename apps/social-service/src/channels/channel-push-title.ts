import { Logger } from '@nestjs/common';

const logger = new Logger('ChannelPushTitle');

/**
 * The data key that asks chat-delivery for the device-composed salon title. Read and removed there
 * (`COMPOSE_TITLE_FROM_DATA_KEY`, chat-delivery `utils/app-version.ts`), never forwarded to a device.
 */
export const COMPOSE_TITLE_FROM_DATA_KEY = 'composeTitleFrom';

/**
 * THE SWITCH OF THE DEVICE-COMPOSED SALON TITLE (sealed community state, E2c PR 2):
 * `CHANNEL_PUSH_COMPOSE_TITLE_FROM=<x.y.z>`, the oldest build that composes `<community> - #<salon>`
 * from the sealed native copy of the names. UNSET (the default) it is OFF and every salon push
 * carries the names exactly as before. The lead sets it once the build with the readers (Android
 * and iOS) is the floor of the stores. Read on every call so a test can flip it.
 *
 * A value that is not `x.y.z` is a misconfiguration that would otherwise read as "off": it is
 * accused at ERROR and answered `null` (off), never guessed at.
 */
export function deviceTitleFloor(): string | null {
  const raw = process.env.CHANNEL_PUSH_COMPOSE_TITLE_FROM?.trim();
  if (!raw) return null;
  if (!/^\d+\.\d+\.\d+$/.test(raw)) {
    logger.error(
      `[CHANNEL_PUSH] CHANNEL_PUSH_COMPOSE_TITLE_FROM=${JSON.stringify(raw)} is not x.y.z - the device-composed title stays OFF`
    );
    return null;
  }
  return raw;
}
