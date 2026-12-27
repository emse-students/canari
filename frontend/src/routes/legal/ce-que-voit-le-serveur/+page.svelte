<script lang="ts">
  import LegalDocument from '$lib/components/legal/LegalDocument.svelte';
  import ServerSeesDocument from '$lib/components/legal/ServerSeesDocument.svelte';
  import { m } from '$lib/paraglide/messages';
</script>

<!-- A public page like the policy it hangs from (reachable signed out), and linked, never pushed:
     the privacy policy and Settings > About carry the only two links (owner, 2026-12-24). -->
<LegalDocument
  title={m.legal_server_sees_title()}
  subtitle={m.legal_server_sees_subtitle()}
  updated="24/12/2026"
>
  <ServerSeesDocument />
</LegalDocument>
