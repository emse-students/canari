<script lang="ts">
  /**
   * The face of the SYSTEM ACTOR: the Canari mark on the brand's ink disc, drawn wherever an item is
   * originated by Canari itself and no person or association owns it (owner, 2026-12-01;
   * `utils/systemActor.ts`). Nothing is fetched and no initials are ever built from the word
   * "Canari". The caller owns shape and size through `class`, as for `AvatarPlaceholder`.
   */
  import { m } from '$lib/paraglide/messages';
  import { CANARI_MARK_SRC, SYSTEM_ACTOR_LABEL } from '$lib/utils/systemActor';

  interface Props {
    /** Classes for shape and size. */
    class?: string;
  }

  let { class: className = '' }: Props = $props();
</script>

<div
  class="bg-cn-ink flex items-center justify-center select-none {className}"
  data-system-actor-avatar
  title={SYSTEM_ACTOR_LABEL}
  aria-label={m.avatar_aria_label({ name: SYSTEM_ACTOR_LABEL })}
>
  <img src={CANARI_MARK_SRC} alt="" class="h-3/4 w-3/4 object-contain" aria-hidden="true" />
</div>
