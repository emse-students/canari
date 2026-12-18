<script lang="ts">
  /** Test stand-in for `FormQuestion`: a question whose file is uploading until the test settles it. */
  import { onMount } from 'svelte';
  import { stubUploads } from './uploadingQuestionStub';
  let { onUploadingChange }: { onUploadingChange?: (uploading: boolean) => void } = $props();
  onMount(() => {
    onUploadingChange?.(true);
    // Per-instance registration, removed with the instance.
    const handle = (v: boolean) => onUploadingChange?.(v);
    stubUploads.push(handle);
    return () => {
      const at = stubUploads.indexOf(handle);
      if (at >= 0) stubUploads.splice(at, 1);
    };
  });
</script>

<p>uploading question</p>
