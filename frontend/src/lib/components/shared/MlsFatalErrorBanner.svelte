<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
  import { m } from '$lib/paraglide/messages';
  import Banner from './Banner.svelte';

  const error = $derived(globalSession.mlsFatalError);

  const config = $derived(
    error === 'oom'
      ? {
          variant: 'danger' as const,
          text: m.mls_error_oom_text(),
          action: m.mls_error_reload_action(),
          onAction: () => window.location.reload(),
          dismissible: false,
        }
      : error === 'private_mode'
        ? {
            variant: 'info' as const,
            text: m.mls_error_private_mode_text(),
            action: m.mls_error_dismiss_action(),
            onAction: () => globalSession.clearMlsFatalError(),
            dismissible: true,
          }
        : error === 'keystore_lost'
          ? {
              variant: 'notice' as const,
              text: m.mls_error_keystore_lost_text(),
              action: m.mls_error_dismiss_action(),
              onAction: () => globalSession.clearMlsFatalError(),
              dismissible: true,
            }
          : error === 'restore_shortfall'
            ? {
                variant: 'notice' as const,
                text: m.mls_error_restore_shortfall_text(),
                action: m.mls_error_dismiss_action(),
                onAction: () => globalSession.clearMlsFatalError(),
                dismissible: true,
              }
            : null
  );
</script>

{#if error && config}
  <!-- `alert`, not `status`: this one is allowed to interrupt what a screen reader is saying,
       because the MLS stack is down and nothing the user types will be sent. -->
  <Banner variant={config.variant} tone="alert">
    <span class="flex-1 truncate" title={config.text}>{config.text}</span>

    {#snippet action()}
      <Button
        variant="bare"
        type="button"
        class="banner-action bg-white/20 transition-colors hover:bg-white/30"
        onclick={config.onAction}
      >
        {config.action}
      </Button>
    {/snippet}
  </Banner>
{/if}
