<!-- The layout's own order, for a page test: the parent follows the names, the page is its child. -->
<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import Page from '../../routes/posts/+page.svelte';
  import type { FeedStoreAccess } from '$lib/posts/feedStore';
  import { followPeerNames } from '$lib/utils/users/followPeerNames.svelte';

  let { access, data }: { access: FeedStoreAccess; data: ComponentProps<typeof Page>['data'] } =
    $props();

  followPeerNames(() => access);
</script>

<Page {data} />
