// @vitest-environment happy-dom
/** An image dropped on the event poster zone goes through the same `onUpload` as a picked one. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  listAssociations: async () => [],
}));

import EventFormModal from './EventFormModal.svelte';
import { blankEventFormValues } from '$lib/calendar/eventForm';
import { flushMacrotask } from '../../../test/flush';
import { dropFiles } from '../../../test/dropFiles';

const mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

async function open(uploading = false) {
  const onUpload = vi.fn(async (_file: File) => {});
  mounted.push(
    mount(EventFormModal, {
      target: document.body,
      props: {
        open: true,
        heading: 'h',
        editing: true,
        values: { ...blankEventFormValues(), title: 'Perm' },
        capabilities: {},
        poster: { url: null, uploading, onUpload, onRemove: async () => {} },
        submitLabel: 'go',
        savingLabel: 'saving',
        onSubmit: async () => {},
        onClose: () => {},
      },
    })
  );
  flushSync();
  await flushMacrotask();
  flushSync();
  return onUpload;
}

const zone = () =>
  document.querySelector('input[accept="image/jpeg,image/png,image/webp"]')!.parentElement!;

describe('EventFormModal - the poster drop zone', () => {
  it('uploads a dropped image through the poster endpoint', async () => {
    const onUpload = await open();
    const file = new File(['x'], 'affiche.png', { type: 'image/png' });
    dropFiles(zone(), [file]);
    expect(onUpload).toHaveBeenCalledWith(file);
  });

  it('takes no drop while an upload runs', async () => {
    const onUpload = await open(true);
    dropFiles(zone(), [new File(['x'], 'affiche.png', { type: 'image/png' })]);
    expect(onUpload).not.toHaveBeenCalled();
  });
});
