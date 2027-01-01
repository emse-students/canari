<script lang="ts">
  import { confettiPieces, seededRng } from '$lib/canaquiz/gameView';

  /** Confetti falling over the projector's podium: `count` pieces from a seeded generator. */
  let { count = 90, seed = 7 }: { count?: number; seed?: number } = $props();
  const pieces = $derived(confettiPieces(count, seededRng(seed)));
</script>

<div class="confetti" aria-hidden="true">
  {#each pieces as piece, i (i)}
    <i
      class={{ round: i % 3 === 0 }}
      style="left:{piece.left}%;background:{piece.color};animation-delay:{piece.delay}s;animation-duration:{piece.duration}s;--dx:{piece.spin /
      30}cqw"
    ></i>
  {/each}
</div>

<style>
  .confetti {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
  }
  i {
    position: absolute;
    top: -3cqw;
    width: 1.2cqw;
    height: 1.8cqw;
    border-radius: 0.25cqw;
    animation: cq-fall linear forwards;
  }
  i.round {
    border-radius: 50%;
    width: 1.3cqw;
    height: 1.3cqw;
  }
  @keyframes cq-fall {
    to {
      transform: translate(var(--dx), 64cqw) rotate(900deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    i {
      animation: none;
      display: none;
    }
  }
</style>
