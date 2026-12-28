<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { Log } from '$lib/utils/Log';
  import {
    createMyRoleHistory,
    formatRoleHistoryPeriod,
    type UserRoleHistoryRow,
  } from '$lib/profile/api';
  import { listAssociations, type Association } from '$lib/associations/api';
  import { associationPickerOptions } from '$lib/associations/selectGroups';
  import Picker from '$lib/components/ui/Picker.svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import { Plus, Trash2 } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { currentUserId } from '$lib/stores/userState.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import {
    isRoleHistoryDeleteOwed,
    tapRoleHistoryDelete,
  } from '$lib/profile/roleHistoryDeleteOwed';

  interface Props {
    entries: UserRoleHistoryRow[];
    editable?: boolean;
    onChanged?: () => void | Promise<void>;
  }

  const props: Props = $props();
  // A delete still owed is as good as done: the row stays off the list, also after a reload or a kill.
  const entries = $derived(
    props.entries.filter((e) => {
      const me = currentUserId();
      return !(me && isRoleHistoryDeleteOwed(me, e.id));
    })
  );
  const editable = $derived(props.editable ?? false);

  let showForm = $state(false);
  let saving = $state(false);
  let formError = $state('');
  let associations = $state<Association[]>([]);
  const associationOptions = $derived(associationPickerOptions(associations));

  let formAssociationId = $state('');
  let formRoleTitle = $state('');
  let formStartYear = $state<number | ''>('');
  let formEndYear = $state<number | ''>('');

  async function ensureAssociations() {
    if (associations.length > 0) return;
    try {
      associations = await listAssociations();
    } catch {
      associations = [];
    }
  }

  async function openForm() {
    formError = '';
    formAssociationId = '';
    formRoleTitle = '';
    formStartYear = '';
    formEndYear = '';
    showForm = true;
    await ensureAssociations();
  }

  async function handleSubmit(e: Event) {
    e.preventDefault();
    if (!formAssociationId || !formRoleTitle.trim()) {
      formError = m.profile_role_history_error_required();
      return;
    }
    saving = true;
    formError = '';
    try {
      await createMyRoleHistory({
        associationId: formAssociationId,
        roleTitle: formRoleTitle.trim(),
        ...(formStartYear !== '' ? { startYear: Number(formStartYear) } : {}),
        ...(formEndYear !== '' ? { endYear: Number(formEndYear) } : {}),
      });
      showForm = false;
      await props.onChanged?.();
    } catch (err) {
      Log.d('roleHistory.handleSubmit failed', err);
      formError = m.profile_role_history_save_error();
    } finally {
      saving = false;
    }
  }

  async function handleDelete(entry: UserRoleHistoryRow) {
    if (
      !(await showConfirm(
        m.profile_role_history_confirm_delete({
          title: entry.roleTitle,
          asso: entry.associationName,
        }),
        {
          danger: true,
          confirmLabel: m.common_delete_button(),
        }
      ))
    ) {
      return;
    }
    const me = currentUserId();
    if (!me) {
      Log.w('ProfileRoleHistory', 'delete not taken: no signed-in account');
      return;
    }
    const result = await tapRoleHistoryDelete(me, entry);
    Log.d('ProfileRoleHistory', `delete of ${entry.id.slice(0, 8)}: ${result}`);
    if (result === 'pending') showToast(m.profile_role_history_delete_pending(), 'info');
    await props.onChanged?.();
  }
</script>

<div class="space-y-3">
  {#if entries.length === 0 && !showForm}
    <p class="text-text-muted text-sm">
      {editable ? m.profile_role_history_add_prompt() : m.profile_role_history_empty()}
    </p>
  {:else}
    <ul class="space-y-2">
      {#each entries as entry (entry.id)}
        <li
          class="bg-cn-surface flex items-start gap-3 rounded-xl border border-black/5 px-4 py-3 dark:border-white/10"
        >
          <div class="mt-0.5 shrink-0">
            <AssociationAvatar
              id={entry.associationId}
              name={entry.associationName}
              logoUrl={entry.associationLogoUrl}
              size="sm"
            />
          </div>
          <div class="min-w-0 flex-1">
            <p class="text-text-main text-sm font-bold">
              {entry.roleTitle}
              <span class="text-text-muted font-semibold"> · </span>
              <a
                href="/associations/{encodeURIComponent(entry.associationSlug)}"
                class="text-cn-dark hover:underline"
              >
                {entry.associationName}
              </a>
            </p>
            {#if formatRoleHistoryPeriod(entry.startYear, entry.endYear)}
              <p class="text-text-muted mt-0.5 text-xs">
                {formatRoleHistoryPeriod(entry.startYear, entry.endYear)}
              </p>
            {/if}
          </div>
          {#if editable}
            <Button
              variant="bare"
              type="button"
              onclick={() => void handleDelete(entry)}
              class="ui-icon-button text-text-muted rounded-lg transition-colors hover:bg-red-500/10 hover:text-red-500"
              title={m.common_delete_button()}
              aria-label={m.common_delete_button()}
            >
              <Trash2 size={16} />
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if editable}
    {#if showForm}
      <form
        class="border-cn-border bg-cn-bg/30 space-y-3 rounded-xl border p-4"
        onsubmit={(e) => void handleSubmit(e)}
      >
        <div class="grid gap-3 sm:grid-cols-2">
          <div class="sm:col-span-2">
            <label for="rh-asso" class="text-text-muted mb-1 block text-xs font-semibold">
              {m.asso_select_group_assos()}
            </label>
            <Picker
              id="rh-asso"
              label={m.asso_select_group_assos()}
              value={formAssociationId}
              options={associationOptions}
              placeholder={m.profile_role_history_choose_asso()}
              onValueChange={(v) => (formAssociationId = v)}
              triggerClass="border-cn-border text-text-main flex w-full items-center justify-between gap-2 rounded-xl border bg-(--cn-surface) px-3 py-2 text-left text-sm"
            />
          </div>
          <div class="sm:col-span-2">
            <Input
              id="rh-role"
              label={m.profile_role_history_role_label()}
              type="text"
              bind:value={formRoleTitle}
              placeholder={m.profile_role_history_role_placeholder()}
            />
          </div>
          <div>
            <Input
              id="rh-start"
              label={m.profile_role_history_start_year_label()}
              type="number"
              min="1900"
              max="2100"
              bind:value={formStartYear}
              placeholder="2018"
            />
          </div>
          <div>
            <Input
              id="rh-end"
              label={m.profile_role_history_end_year_label()}
              type="number"
              min="1900"
              max="2100"
              bind:value={formEndYear}
              placeholder="2019"
            />
          </div>
        </div>
        {#if formError}
          <p class="text-red-err text-sm">{formError}</p>
        {/if}
        <div class="flex justify-end gap-2">
          <Button
            variant="bare"
            type="button"
            onclick={() => (showForm = false)}
            class="border-cn-border rounded-xl border px-4 py-2 text-sm font-semibold"
          >
            {m.common_cancel_button()}
          </Button>
          <Button variant="primary" type="submit" disabled={saving}>
            {saving ? m.common_saving_label() : m.common_add_button()}
          </Button>
        </div>
      </form>
    {:else}
      <Button
        variant="bare"
        type="button"
        onclick={() => void openForm()}
        class="border-cn-border text-text-muted hover:text-text-main hover:border-accent/50 inline-flex items-center gap-2 rounded-xl border border-dashed px-4 py-2.5 text-sm font-semibold transition-colors"
      >
        <Plus size={16} />
        {m.profile_role_history_add_button()}
      </Button>
    {/if}
  {/if}
</div>
