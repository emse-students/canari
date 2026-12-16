import { flushSync } from 'svelte';

/** A drag event whose transfer is shaped like a browser's file drag (`types` lists `Files`). */
export function fileDragEvent(type: string, files: File[] = []): DragEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      files,
      items: [],
      types: ['Files'],
      effectAllowed: 'all',
      dropEffect: 'none',
      getData: () => '',
    },
  });
  return event;
}

/** Enters, hovers and drops `files` on `zone`, as a file manager does; returns the drop event. */
export function dropFiles(zone: Element, files: File[]): DragEvent {
  zone.dispatchEvent(fileDragEvent('dragenter'));
  zone.dispatchEvent(fileDragEvent('dragover'));
  flushSync();
  const drop = fileDragEvent('drop', files);
  zone.dispatchEvent(drop);
  flushSync();
  return drop;
}
