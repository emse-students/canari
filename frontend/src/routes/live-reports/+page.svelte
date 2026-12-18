<script lang="ts">
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import BureauLiveChatReports from '$lib/components/moderation/BureauLiveChatReports.svelte';
  import { m } from '$lib/paraglide/messages';
</script>

<!--
  THE BUREAU'S SCREEN for the reported chat lines of its associations' lives. Outside `/admin` on
  purpose: that shell admits content moderators and tiers only, and this reader is neither. The
  server is the gate (an empty list for a reader who speaks for no association).
-->
<PageContainer>
  <PageHeader
    title={m.bureau_live_reports_title()}
    subtitle={m.bureau_live_reports_subtitle()}
    backHref="/dashboard"
  />
  <BureauLiveChatReports />
</PageContainer>
