<script lang="ts">
  /**
   * A test stand-in for `Sidebar` that RECORDS the props the page hands it, so a test can read which
   * handlers exist (`sidebarProbe`). It draws nothing.
   */
  import { sidebarProbe } from '../sidebarProbe';

  let props: Record<string, unknown> = $props();

  $effect(() => {
    sidebarProbe.props = { ...props };
    sidebarProbe.mounted = true;
    return () => {
      sidebarProbe.mounted = false;
    };
  });
</script>
