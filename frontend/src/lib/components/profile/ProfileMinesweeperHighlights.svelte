<script lang="ts">
  import ProfileMinesweeperAchievementCount from './ProfileMinesweeperAchievementCount.svelte';
  import ProfileMinesweeperBadge from './ProfileMinesweeperBadge.svelte';
  import ProfileMinesweeperMedalStrip from './ProfileMinesweeperMedalStrip.svelte';

  interface Props {
    /** Profile owner whose Minesweeper highlights to show. */
    userId: string;
    /** True on one's own profile (the own endpoint), false on someone else's (the public one). */
    self?: boolean;
  }

  let { userId, self = false }: Props = $props();
</script>

<!--
  THE PROFILE'S MINESWEEPER BLOCK (owner, 2026-12-22: the one lopsided row was "bancal"): the medals on their OWN row,
  the two pills ("Demineur #N", "N succes") on a second row, both centred under the name (left-aligned with it from
  `sm`, where the header is). Each part loads and hides itself, so a row with nothing in it is `hidden` until it holds a link (no gap,
  no height) and the whole block takes no margin until something is drawn.
-->
<div class="flex flex-col gap-2 has-[a]:mt-2" data-testid="profile-minesweeper-highlights">
  <div
    class="hidden flex-wrap justify-center has-[a]:flex sm:justify-start"
    data-testid="profile-minesweeper-medals-row"
  >
    <ProfileMinesweeperMedalStrip {userId} {self} />
  </div>
  <div
    class="hidden flex-wrap items-center justify-center gap-2 has-[a]:flex sm:justify-start"
    data-testid="profile-minesweeper-pills-row"
  >
    <ProfileMinesweeperBadge {userId} />
    <ProfileMinesweeperAchievementCount {userId} {self} />
  </div>
</div>
