<script lang="ts">
  /**
   * HEADLESS: delivers the writes the account owes the server (`owedWrites.ts`) - a salon edit, a
   * salon reaction, a moderation report made without an answer - whatever page is on screen. Once the
   * session is up it flushes, then again at every reconnect and every return to the foreground. The
   * salon ones wait for their salon to be sealable on this device; the others go at once.
   */
  import { globalSession as session } from '$lib/stores/globalChatSingleton.svelte';
  import { startOwedWrites } from '$lib/utils/chat/owedWrites';
  import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';

  $effect(() => {
    const userId = session.userId;
    if (!userId || !session.isLoggedIn) return;
    registerOwedWriteHandlers();
    return startOwedWrites(userId);
  });
</script>
