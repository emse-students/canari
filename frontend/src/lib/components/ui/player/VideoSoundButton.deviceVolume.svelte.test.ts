// @vitest-environment happy-dom
/** The speaker glyph shows a device at volume 0 as struck, and the reader's own answer is untouched. */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import VideoSoundButton from './VideoSoundButton.svelte';
import { videoSound } from '$lib/stores/videoSound.svelte';

let instance: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (instance) unmount(instance);
  instance = null;
  document.body.innerHTML = '';
  videoSound.setDeviceVolume(1);
});

describe('VideoSoundButton at device volume 0', () => {
  it('an audible answer wears the struck glyph while the device is silent, and the plain one after', () => {
    instance = mount(VideoSoundButton, {
      target: document.body,
      props: { muted: false, onToggle: () => {} },
    });
    expect(document.querySelector('[data-video-sound="on"]')).not.toBeNull();
    videoSound.setDeviceVolume(0);
    flushSync();
    expect(document.querySelector('[data-video-sound="off"]')).not.toBeNull();
    expect(document.querySelector('[data-video-sound="on"]')).toBeNull();
    videoSound.setDeviceVolume(0.5);
    flushSync();
    expect(document.querySelector('[data-video-sound="on"]')).not.toBeNull();
  });
});
