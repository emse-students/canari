<script lang="ts">
  /** Stands in for `MailAttachmentViewer` in the thread tests: says what it was asked to show. */
  let { kind, fileName }: { kind: string; fileName: string } = $props();
</script>

<div data-mail-viewer={kind} data-mail-viewer-name={fileName}></div>
