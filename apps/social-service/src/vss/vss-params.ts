import { NotFoundException } from '@nestjs/common';
import type { Hex } from './vss-codec';

/** A 32-byte id from a route, or the 404 of a thing that is not there. */
export function hex32OrNotFound(text: string): Hex {
  if (!/^[0-9a-f]{64}$/.test(text)) throw new NotFoundException();
  return text;
}

/** A 16-byte id from a route (an attachment's), or the 404 of a thing that is not there. */
export function hex16OrNotFound(text: string): Hex {
  if (!/^[0-9a-f]{32}$/.test(text)) throw new NotFoundException();
  return text;
}
