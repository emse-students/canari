<script lang="ts">
  /**
   * THE GRADUATION CAP (owner, 2026-12-06): the "Apprentissage" icon, drawn in the miner's lamp's hand - flat
   * fills with one lit facet, brass details, the fixed `--color-pic-*` tokens - so the three modes of the mode
   * modal read as one family. Decorative: the row that wears it carries the label.
   */
  interface Props {
    /** Height in px; the drawing is square and drawn small by default (24 in a 32 box): a cap is wide, so it takes less of the box than the tall lamp to weigh the same. */
    size?: number;
    class?: string;
  }

  let { size = 24, class: className = '' }: Props = $props();
</script>

<svg
  viewBox="0 0 40 40"
  width={size}
  height={size}
  aria-hidden="true"
  class="shrink-0 {className}"
  data-icon="cap"
>
  <polygon style="fill: var(--color-pic-metal)" points="9,18 9,27 20,32 31,27 31,18"></polygon>
  <polygon style="fill: var(--color-pic-metal-lit)" points="9,18 9,27 15,29.7 15,21"></polygon>
  <ellipse style="fill: var(--color-pic-metal-dark)" cx="20" cy="18" rx="11" ry="3"></ellipse>
  <polygon style="fill: var(--color-pic-tunic-lit)" points="20,5 38,14 20,23 2,14"></polygon>
  <polygon style="fill: var(--color-pic-tunic)" points="20,14 38,14 20,23"></polygon>
  <polygon style="fill: var(--color-pic-metal-lit)" points="20,5 29,9.5 20,14 11,9.5"></polygon>
  <circle style="fill: var(--color-pic-gold-dark)" cx="20" cy="14" r="2"></circle>
  <line
    style="stroke: var(--color-pic-gold-dark)"
    x1="20"
    y1="14"
    x2="34"
    y2="16.5"
    stroke-width="1.6"
  ></line>
  <line
    style="stroke: var(--color-pic-gold-dark)"
    x1="34"
    y1="16.5"
    x2="34"
    y2="26"
    stroke-width="1.6"
  ></line>
  <rect style="fill: var(--color-pic-gold)" x="32" y="25" width="4" height="3" rx="1"></rect>
  <polygon style="fill: var(--color-pic-gold-dark)" points="32,28 36,28 37,35 31,35"></polygon>
</svg>
