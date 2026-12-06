<script lang="ts">
  /**
   * THE TROPHY (owner, 2026-12-06): the "Classe" icon, drawn in the miner's lamp's hand - flat brass fills with
   * one lit facet and darker rims, the fixed `--color-pic-*` tokens - so the three modes of the mode modal read
   * as one family. Decorative: the row that wears it carries the label.
   */
  interface Props {
    /** Height in px; the width follows the drawing's 30:44 ratio, as the lamp's does (a tall, narrow mass). */
    size?: number;
    class?: string;
  }

  let { size = 30, class: className = '' }: Props = $props();
</script>

<svg
  viewBox="0 0 30 44"
  width={Math.round((size * 30) / 44)}
  height={size}
  aria-hidden="true"
  class="shrink-0 {className}"
  data-icon="trophy"
>
  <path
    style="stroke: var(--color-pic-gold-dark)"
    d="M8 8 Q2 8 3.5 13.5 Q5 18 10 19"
    fill="none"
    stroke-width="2"
  ></path>
  <path
    style="stroke: var(--color-pic-gold-dark)"
    d="M22 8 Q28 8 26.5 13.5 Q25 18 20 19"
    fill="none"
    stroke-width="2"
  ></path>
  <rect style="fill: var(--color-pic-gold-dark)" x="6" y="4" width="18" height="3" rx="1"></rect>
  <path style="fill: var(--color-pic-gold)" d="M7 7 H23 Q23 26 15 28 Q7 26 7 7"></path>
  <path style="fill: var(--color-pic-gold-shade)" d="M19 7 H23 Q23 26 15 28 Q19.5 24 19 7"></path>
  <path style="fill: var(--color-pic-flame-core)" d="M9.5 9 H12 Q12 19 11 22 Q9.5 17 9.5 9"></path>
  <rect style="fill: var(--color-pic-gold-dark)" x="13" y="28" width="4" height="6"></rect>
  <rect style="fill: var(--color-pic-gold-shade)" x="9" y="34" width="12" height="3" rx="1"></rect>
  <polygon style="fill: var(--color-pic-metal)" points="8,37 22,37 23,43 7,43"></polygon>
  <polygon style="fill: var(--color-pic-metal-lit)" points="8,37 12,37 11,43 7,43"></polygon>
</svg>
