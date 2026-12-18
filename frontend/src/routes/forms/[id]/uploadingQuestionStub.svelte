<script lang="ts">
  /** Test stand-in for `FormQuestion`: a question whose file is always still uploading. */
  import { onMount } from 'svelte';
  let { onUploadingChange }: { onUploadingChange?: (uploading: boolean) => void } = $props();
  onMount(() => onUploadingChange?.(true));
  // The test settles the upload through this handle.
  (globalThis as { __setStubUploading?: (v: boolean) => void }).__setStubUploading = (v) =>
    onUploadingChange?.(v);
</script>

<p>uploading question</p>
