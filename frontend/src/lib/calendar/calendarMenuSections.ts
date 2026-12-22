import { CalendarCheck, FileDown, FileImage, FilePlus } from '@lucide/svelte';
import type { MenuListSection } from '$lib/components/ui/menuList';
import type { PublishedMonthSheet } from '$lib/associations/api';
import { sheetLabel } from '$lib/calendar/publishedMonthSheets.svelte';
import { m } from '$lib/paraglide/messages';

/** Keys of the calendar menus, handed back to `onSelect`. */
export const SUBSCRIBE_KEY = 'subscribe';
export const EXPORT_KEY = 'export';
/** `pdf:<sheet id>` or `png:<sheet id>`. */
export function sheetKey(kind: 'pdf' | 'png', sheet: PublishedMonthSheet): string {
  return `${kind}:${sheet.id}`;
}

/** The subscription entry, alone in its section. */
export function subscribeSection(): MenuListSection {
  return { items: [{ key: SUBSCRIBE_KEY, label: m.calendar_subscribe(), Icon: CalendarCheck }] };
}

/**
 * THE DOWNLOADS: one section per published sheet, titled with the month and the spaces it covers
 * (the spaces are always named), holding its PDF and its PNG; then, for an officer, the tool that
 * GENERATES a PDF of the agenda as it stands (a different thing from the frozen sheet, so it sits
 * in a section of its own that says so). Empty when there is nothing to offer.
 */
export function downloadSections(
  sheets: PublishedMonthSheet[],
  monthName: string,
  canExportPdf: boolean
): MenuListSection[] {
  const sections: MenuListSection[] = sheets.map((sheet) => ({
    title: m.calendar_month_download_label({ month: monthName, space: sheetLabel(sheet) }),
    items: [
      { key: sheetKey('pdf', sheet), label: m.calendar_export_format_pdf(), Icon: FileDown },
      { key: sheetKey('png', sheet), label: m.calendar_export_format_png(), Icon: FileImage },
    ],
  }));
  if (canExportPdf) {
    sections.push({
      title: sheets.length > 0 ? m.calendar_export_section() : undefined,
      items: [{ key: EXPORT_KEY, label: m.calendar_export_pdf(), Icon: FilePlus }],
    });
  }
  return sections;
}

/** What a menu key asks for; `unknown` is logged by the caller, never guessed at. */
export type CalendarAction =
  | { kind: 'subscribe' }
  | { kind: 'export' }
  | { kind: 'download'; format: 'pdf' | 'png'; sheetId: string }
  | { kind: 'unknown' };

/** The inverse of {@link sheetKey} and the two fixed keys. */
export function parseActionKey(key: string): CalendarAction {
  if (key === SUBSCRIBE_KEY) return { kind: 'subscribe' };
  if (key === EXPORT_KEY) return { kind: 'export' };
  const at = key.indexOf(':');
  const format = key.slice(0, at);
  const sheetId = key.slice(at + 1);
  if (at > 0 && sheetId && (format === 'pdf' || format === 'png')) {
    return { kind: 'download', format, sheetId };
  }
  return { kind: 'unknown' };
}
