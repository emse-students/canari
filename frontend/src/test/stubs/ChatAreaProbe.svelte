<script lang="ts">
  /**
   * A test stand-in for `ChatArea` that RECORDS the props the page hands the thread, so a test can read
   * them (`chatAreaProbe`). It draws nothing.
   */
  import { chatAreaProbe } from '../sidebarProbe';

  let props: Record<string, unknown> = $props();

  $effect(() => {
    chatAreaProbe.props = { ...props };
  });
</script>
