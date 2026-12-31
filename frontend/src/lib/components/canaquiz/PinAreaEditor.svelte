<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import PinStage from './game/PinStage.svelte';
  import {
    PIN_RADIUS_MAX,
    PIN_RADIUS_MIN,
    radiusFromPercent,
    radiusToPercent,
    ratioOf,
    type PinArea,
    type PinPoint,
  } from '$lib/canaquiz/pinView';

  /**
   * The author's side of a pin question: the chosen image with the circle on it. A tap on the image
   * moves the centre, the range sets the radius, and once the picture has loaded its proportion
   * (`ratio`) is stored so the server can measure a distance without the file. Emits the whole area.
   */
  interface Props {
    imageUrl: string;
    imageAlt?: string;
    area: PinArea;
    onChange: (area: PinArea) => void;
  }
  let { imageUrl, imageAlt = '', area, onChange }: Props = $props();

  function place(point: PinPoint): void {
    Log.d('CANAQUIZ', 'author moves the centre of the pin area');
    onChange({ ...area, cx: point.x, cy: point.y });
  }

  function size(e: Event): void {
    const r = radiusFromPercent(Number((e.currentTarget as HTMLInputElement).value));
    Log.d('CANAQUIZ', 'author resizes the pin area');
    onChange({ ...area, r });
  }

  function loaded(w: number, h: number): void {
    const ratio = ratioOf(w, h);
    if (Math.abs(ratio - area.ratio) < 1e-6) return;
    Log.d('CANAQUIZ', 'pin area ratio taken from the loaded image');
    onChange({ ...area, ratio });
  }
</script>

<div class="flex flex-col gap-2" data-testid="canaquiz-pin-editor">
  <PinStage
    {imageUrl}
    alt={imageAlt}
    {area}
    marker={{ x: area.cx, y: area.cy }}
    label={m.canaquiz_pin_area_label()}
    onPlace={place}
    onImageSize={loaded}
  />
  <label class="flex items-center gap-3 text-sm">
    <span>{m.canaquiz_pin_radius()}</span>
    <input
      type="range"
      class="flex-1"
      min={Math.round(PIN_RADIUS_MIN * 100)}
      max={Math.round(PIN_RADIUS_MAX * 100)}
      step="1"
      value={radiusToPercent(area.r)}
      oninput={size}
    />
    <output>{radiusToPercent(area.r)} %</output>
  </label>
</div>
