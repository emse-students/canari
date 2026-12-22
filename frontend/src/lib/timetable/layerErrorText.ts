import { m } from '$lib/paraglide/messages';
import type { LocalEdit } from './personalLayerSync';

/** The sentence for a personal-layer change that was not kept, by Paraglide (the member's words, never a code). */
export function layerErrorText(reason: Extract<LocalEdit, { ok: false }>['reason']): string {
  switch (reason) {
    case 'full':
    case 'too_large':
      return m.timetable_layer_error_full();
    case 'floors_full':
      return m.timetable_layer_error_floors_full();
    case 'past':
      return m.timetable_layer_error_past();
    case 'locked':
    case 'not_kept':
      return m.timetable_layer_error_not_kept();
    default:
      return m.timetable_layer_error_invalid();
  }
}
