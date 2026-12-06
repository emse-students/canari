<script lang="ts">
  /**
   * THE TROPHY (owner, 2026-12-06): the "Classe" icon, drawn in the miner's lamp's hand - flat brass fills with
   * one lit facet and darker rims, the fixed `--color-pic-*` tokens - so the three modes of the mode modal read
   * as one family. Decorative: the row that wears it carries the label.
   */
  interface Props {
    /** Height in px; the drawing is square. */
    size?: number;
    class?: string;
  }

  let { size = 28, class: className = '' }: Props = $props();
</script>

<svg
  viewBox="0 0 40 40"
  width={size}
  height={size}
  aria-hidden="true"
  class="shrink-0 {className}"
  data-icon="trophy"
>
  <path
    style="stroke: var(--color-pic-gold-dark)"
    d="M10 9 Q2 9 4 16 Q6 22 13 23"
    fill="none"
    stroke-width="2.2"
  ></path>
  <path
    style="stroke: var(--color-pic-gold-dark)"
    d="M30 9 Q38 9 36 16 Q34 22 27 23"
    fill="none"
    stroke-width="2.2"
  ></path>
  <rect style="fill: var(--color-pic-gold-dark)" x="9" y="5" width="22" height="3" rx="1"></rect>
  <path style="fill: var(--color-pic-gold)" d="M10 8 H30 Q30 24 20 25 Q10 24 10 8"></path>
  <path style="fill: var(--color-pic-gold-shade)" d="M24 8 H30 Q30 24 20 25 Q25 22 24 8"></path>
  <path style="fill: var(--color-pic-flame-core)" d="M13 10 H16 Q16 19 14.5 21 Q13 17 13 10"></path>
  <rect style="fill: var(--color-pic-gold-dark)" x="18" y="25" width="4" height="5"></rect>
  <rect style="fill: var(--color-pic-gold-shade)" x="13" y="30" width="14" height="3" rx="1"></rect>
  <polygon style="fill: var(--color-pic-metal)" points="10,33 30,33 31,37 9,37"></polygon>
  <polygon style="fill: var(--color-pic-metal-lit)" points="10,33 15,33 14,37 9,37"></polygon>
</svg>
