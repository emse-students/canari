<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { resolve } from '$app/paths';
  import { goto } from '$app/navigation';
  import { onMount, untrack } from 'svelte';
  import { Log } from '$lib/utils/Log';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import Picker from '$lib/components/ui/Picker.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import {
    createAssociation,
    getAssociationAudiences,
    listAssociations,
    listDependencies,
    listMyAssociations,
    setAssociationAudiences,
    type Association,
    type AudienceRule,
  } from '$lib/associations/api';
  import {
    createParentField,
    creatorBdes,
    dependencyRefusalMessage,
    governingParentId,
    labelCandidates,
    parentCandidates,
    type CreateParentField,
  } from '$lib/associations/dependencies';
  import {
    inheritedRules,
    reachChoiceToRules,
    type Cell,
    type ReachChoice,
  } from '$lib/associations/audienceRules';
  import { audienceLine } from '$lib/associations/audienceText';
  import CellPicker from '$lib/components/associations/CellPicker.svelte';
  import { formationsOfCampus, gridHasCouple } from '$lib/grid/campusGrid.svelte';
  import {
    CAMPUSES,
    campusLabel,
    formationLabel,
    type Campus,
    type Formation,
  } from '$lib/profile/miconnectProfile';
  import { fetchMyProfile, isGlobalAdmin } from '$lib/stores/user';
  import ProfileCampusPrompt from '$lib/components/profile/ProfileCampusPrompt.svelte';
  import {
    AUDIENCE_REFUSAL,
    audienceRefusalCode,
    audienceRefusalText,
  } from '$lib/associations/audienceRefusal';
  import { showToast } from '$lib/stores/toast.svelte';
  import { clearLocalDraft, keepOrClearLocalDraft, loadLocalDraft } from '$lib/utils/localDraft';
  import {
    ASSOCIATION_CREATE_DRAFT_KIND,
    associationEditDraftOf,
    differsFromSaved,
    readAssociationEditDraft,
  } from '$lib/associations/associationFormDraft';
  import { ASSOCIATION_SLUG_EXHAUSTED, SocialApiError } from '$lib/associations/api';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** What this page creates: the three directories share ONE flow and differ by what it asks. */
    kind: 'association' | 'list' | 'institution';
  }

  let { kind }: Props = $props();

  let name = $state('');
  let description = $state('');
  let contactEmail = $state('');
  /** Lists only. */
  let promo = $state<number | ''>('');
  let parentAssociationId = $state('');
  /**
   * The parent field (WP-D1, reform 2.5): the BDE the new entity depends on - its creator's only
   * one, or one picked among several - and, for a list, an association to be shown under (G3).
   */
  let parentField = $state<CreateParentField>({
    options: [],
    initial: '',
    fixed: null,
    required: false,
    bdeIds: [],
  });
  /** The creator's campus: what an entity with no parent BDE addresses. */
  let myCampus = $state<Campus | ''>('');
  /** Who will see the new association or list; `null` while unknown (nothing is shown then). */
  let audience = $state<AudienceRule[] | null>(null);
  let parentLoaded = $state(false);
  /** Institutions only: the ceiling of their reach, written right after the creation. */
  let reach = $state<ReachChoice>('none');
  let reachCampus = $state<Campus | ''>('');
  let reachFormation = $state<Formation | ''>('');
  /** The `custom` choice: the pairs ticked on the grid. */
  let reachCells = $state<Set<Cell>>(new Set());
  let submitting = $state(false);
  let error = $state('');
  /**
   * The creator's profile has no campus (decision 5 of the audiences chantier): an association or a
   * list takes its creator's campus as its default audience, so the profile prompt replaces the form
   * rather than letting the server's refusal be the first the creator hears of it.
   */
  let campusMissing = $state(false);

  /** Everything that differs between the three kinds, resolved at render (Paraglide). */
  const copy = $derived(
    {
      association: {
        heading: m.assoc_new_heading(),
        back: m.assoc_new_back(),
        backHref: '/associations',
        nameLabel: m.assoc_new_name_label(),
        namePlaceholder: m.assoc_new_name_placeholder(),
        descPlaceholder: m.assoc_new_desc_placeholder(),
        emailPlaceholder: 'contact@asso.fr',
        submit: m.assoc_new_create_btn(),
        failure: m.assoc_new_error_fallback(),
      },
      list: {
        heading: m.list_new_create_btn(),
        back: m.list_new_back(),
        backHref: '/lists',
        nameLabel: m.list_new_name_label(),
        namePlaceholder: m.list_new_name_placeholder(),
        descPlaceholder: m.list_new_desc_placeholder(),
        emailPlaceholder: 'contact@liste.fr',
        submit: m.list_new_create_btn(),
        failure: m.list_new_error_fallback(),
      },
      institution: {
        heading: m.inst_new_create_btn(),
        back: m.inst_new_back(),
        backHref: '/institutions',
        nameLabel: m.inst_new_name_label(),
        namePlaceholder: m.inst_new_name_placeholder(),
        descPlaceholder: m.inst_new_desc_placeholder(),
        emailPlaceholder: 'contact@emse.fr',
        submit: m.inst_new_create_btn(),
        failure: m.inst_new_error_fallback(),
      },
    }[kind]
  );

  const reachOptions = $derived<PickerOption[]>([
    { value: 'none', label: m.inst_new_reach_none() },
    { value: 'school', label: m.inst_new_reach_school() },
    { value: 'campus', label: m.inst_new_reach_campus() },
    { value: 'cell', label: m.inst_new_reach_cell() },
    { value: 'custom', label: m.inst_new_reach_custom() },
  ]);
  const campusOptions = $derived<PickerOption[]>(
    CAMPUSES.map((c) => ({ value: c, label: campusLabel(c) }))
  );
  /** Only the formations attached to the chosen campus: a couple the grid does not hold is not offered. */
  const formationOptions = $derived<PickerOption[]>(
    formationsOfCampus(reachCampus).map((f) => ({ value: f, label: formationLabel(f) }))
  );

  /** A choice that still lacks its campus or formation cannot be submitted (it would reach nobody). */
  const reachIncomplete = $derived(
    kind === 'institution' &&
      ((reach === 'campus' && !reachCampus) ||
        (reach === 'cell' &&
          (!reachCampus || !reachFormation || !gridHasCouple(reachFormation, reachCampus))) ||
        (reach === 'custom' && reachCells.size === 0))
  );

  // What was typed and never created (a failed send, a kill, no network) is kept on the device
  // (`$lib/utils/localDraft`, owner 2026-11-30): per kind of entity, name and text fields only.
  const NO_FIELDS = associationEditDraftOf({
    name: '',
    description: '',
    contactEmail: '',
    promo: '',
  });
  const keptCreate = loadLocalDraft(
    ASSOCIATION_CREATE_DRAFT_KIND,
    untrack(() => kind),
    readAssociationEditDraft
  );
  if (keptCreate) {
    name = keptCreate.name;
    description = keptCreate.description;
    contactEmail = keptCreate.contactEmail;
    promo = keptCreate.promo === '' ? '' : Number(keptCreate.promo);
  }

  $effect(() => {
    const typed = associationEditDraftOf({ name, description, contactEmail, promo });
    keepOrClearLocalDraft(
      ASSOCIATION_CREATE_DRAFT_KIND,
      kind,
      typed,
      differsFromSaved(typed, NO_FIELDS)
    );
  });

  onMount(async () => {
    if (keptCreate) {
      Log.d(`create.draft restored from the device (${kind})`);
      showToast(m.local_draft_restored(), 'info');
    }
    // D20/D24: the server refuses anyone else, so a reader who cannot create one is sent back
    // rather than shown a form that can only fail.
    if (kind === 'institution' && !isGlobalAdmin()) {
      void goto(resolve('/institutions'), { replace: true });
      return;
    }
    if (kind !== 'institution') {
      try {
        const me = await fetchMyProfile();
        myCampus = CAMPUSES.find((c) => c === me.campus) ?? '';
        campusMissing = !myCampus;
      } catch (err) {
        // Unknown is not "missing": the server's typed refusal still answers on submit.
        Log.d('create.profile failed', err);
      }
    }
    if (kind !== 'institution') await loadParentField(kind);
  });

  /**
   * Shows the audience the server will give: a copy of the parent BDE's, or the creator's campus
   * with no parent (`AssociationsService.create`). Read again when another parent is picked; an
   * answer for a parent no longer picked is dropped.
   */
  $effect(() => {
    if (kind === 'institution' || !parentLoaded) return;
    const parentId = governingParentId(parentField, parentAssociationId);
    const campus = myCampus;
    audience = null;
    if (parentId === null) {
      if (!parentField.required && campus) audience = [{ formation: null, campus }];
      return;
    }
    let stale = false;
    getAssociationAudiences(parentId)
      .then((rules) => {
        if (!stale) audience = inheritedRules(rules, campus);
      })
      .catch((err: unknown) => Log.d('create.audience read failed', err));
    return () => {
      stale = true;
    };
  });

  /**
   * Reads who the new entity may depend on: every BDE for a platform admin (the Dependencies
   * panel's own list), the creator's `MANAGE_ASSO` BDEs otherwise. A failed read leaves the field
   * empty - the server still applies the default parent, and refuses with a typed code if it must.
   */
  async function loadParentField(of: 'association' | 'list') {
    const admin = isGlobalAdmin();
    try {
      if (admin) {
        const all = await listDependencies();
        parentField = createParentField(of, true, parentCandidates(all), labelCandidates(all));
      } else {
        const [mine, catalogue] = await Promise.all([
          listMyAssociations(),
          of === 'list' ? listAssociations('association') : Promise.resolve([] as Association[]),
        ]);
        const labels = catalogue.filter((a) => !a.isBDE && !a.archived);
        parentField = createParentField(of, false, creatorBdes(mine), labels);
      }
      parentAssociationId = parentField.initial;
      parentLoaded = true;
      Log.d(
        `create.parents (${of}): ${parentField.options.length} option(s), fixed ${parentField.fixed?.id ?? 'none'}, required ${parentField.required}`
      );
    } catch (err) {
      Log.d('create.parents failed', err);
    }
  }

  async function handleSubmit() {
    if (!name.trim()) {
      error = m.assoc_new_error_required();
      return;
    }
    if (parentField.required && !parentAssociationId) {
      error = m.dependency_err_parent_choice_required();
      return;
    }
    submitting = true;
    error = '';
    try {
      const created = await createAssociation({
        name: name.trim(),
        type: kind === 'association' ? undefined : kind,
        description: description.trim() || undefined,
        contactEmail: contactEmail.trim() || undefined,
        ...(kind === 'list' ? { promo: promo !== '' ? Number(promo) : undefined } : {}),
        ...(kind !== 'institution' && parentAssociationId ? { parentAssociationId } : {}),
      });
      clearLocalDraft(ASSOCIATION_CREATE_DRAFT_KIND, kind);
      if (kind === 'institution') {
        await finishInstitution(created);
        return;
      }
      await goto(resolve(`${kind === 'list' ? 'lists' : 'associations'}/${created.slug}`));
    } catch (err) {
      Log.d(`create.submit failed (${kind})`, err);
      const refusal = audienceRefusalCode(err);
      if (refusal === AUDIENCE_REFUSAL.CREATOR_CAMPUS_REQUIRED) {
        campusMissing = true;
      } else if (err instanceof SocialApiError && err.code === ASSOCIATION_SLUG_EXHAUSTED) {
        Log.d(`create.submit: no free slug for this name (${kind})`);
        error = m.assoc_new_error_slug_exhausted();
      } else {
        error = refusal
          ? audienceRefusalText(refusal)
          : (dependencyRefusalMessage(err) ?? copy.failure);
      }
    } finally {
      submitting = false;
    }
  }

  /**
   * Writes the audience chosen on the form, then opens the members tab: an institution is usable
   * once it has a reach and people who may publish in its name. The institution EXISTS by now, so a
   * failed write is announced and the reader still lands where they can fix it - staying here would
   * invite a second creation of the same slug.
   */
  async function finishInstitution(created: Association) {
    const rules = reachChoiceToRules(reach, reachCampus, reachFormation, reachCells);
    if (rules.length > 0) {
      try {
        await setAssociationAudiences(created.id, rules);
      } catch (err) {
        Log.d('create.audiences failed', err);
        showToast(m.inst_new_reach_error());
      }
    }
    await goto(resolve(`associations/${created.slug}/edit/members`));
  }
</script>

<PageContainer>
  <PageHeader title={copy.heading} backHref={copy.backHref} backLabel={copy.back} />

  {#if campusMissing}
    <ProfileCampusPrompt />
  {:else}
    <form
      class="border-cn-border bg-cn-surface space-y-5 rounded-2xl border p-6"
      onsubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
    >
      <Input label={copy.nameLabel} bind:value={name} placeholder={copy.namePlaceholder} required />

      {#if kind === 'list'}
        <Input
          label={m.list_new_promo_label()}
          type="number"
          bind:value={promo}
          placeholder="2027"
        />
      {/if}

      {#if kind !== 'institution' && parentField.options.length > 0}
        {const parentLabel = $derived(
          kind === 'list' ? m.list_new_parent_label() : m.create_parent_label()
        )}
        <div data-create-parent>
          <label for="create-parent" class="text-text-main mb-2 ml-1 block text-sm font-bold">
            {parentLabel}
          </label>
          <Picker
            id="create-parent"
            value={parentAssociationId}
            options={parentField.options}
            label={parentLabel}
            variant="field"
            density="default"
            invalid={parentField.required && !!error && !parentAssociationId}
            onValueChange={(v) => (parentAssociationId = v)}
          />
        </div>
      {:else if kind !== 'institution' && parentField.fixed}
        <p class="text-text-muted text-sm" data-create-parent-fixed>
          {m.create_parent_only({ name: parentField.fixed.name })}
        </p>
      {/if}

      {#if audience}
        <div class="text-text-muted space-y-1 text-sm" data-create-audience>
          <p>{audienceLine(audience)}</p>
          <p class="text-xs">{m.create_audience_hint()}</p>
        </div>
      {/if}

      <Textarea
        label={m.assoc_new_desc_label()}
        bind:value={description}
        placeholder={copy.descPlaceholder}
        rows={3}
      />

      <Input
        label={m.assoc_new_email_label()}
        type="email"
        bind:value={contactEmail}
        placeholder={copy.emailPlaceholder}
      />

      {#if kind === 'institution'}
        <div class="space-y-3">
          <div>
            <label for="create-reach" class="text-text-main mb-2 ml-1 block text-sm font-bold">
              {m.inst_new_reach_label()}
            </label>
            <Picker
              id="create-reach"
              value={reach}
              options={reachOptions}
              label={m.inst_new_reach_label()}
              variant="field"
              density="default"
              onValueChange={(v) => (reach = v as ReachChoice)}
            />
            <p class="text-text-muted mt-2 ml-1 text-xs">{m.inst_new_reach_hint()}</p>
          </div>
          {#if reach === 'campus' || reach === 'cell'}
            <div class="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  for="create-reach-campus"
                  class="text-text-main mb-2 ml-1 block text-sm font-bold"
                >
                  {m.inst_new_reach_campus_label()}
                </label>
                <Picker
                  id="create-reach-campus"
                  value={reachCampus}
                  options={campusOptions}
                  label={m.inst_new_reach_campus_label()}
                  variant="field"
                  density="default"
                  onValueChange={(v) => {
                    reachCampus = v as Campus;
                    if (reachFormation && !gridHasCouple(reachFormation, reachCampus))
                      reachFormation = '';
                  }}
                />
              </div>
              {#if reach === 'cell'}
                <div>
                  <label
                    for="create-reach-formation"
                    class="text-text-main mb-2 ml-1 block text-sm font-bold"
                  >
                    {m.inst_new_reach_formation_label()}
                  </label>
                  <Picker
                    id="create-reach-formation"
                    value={reachFormation}
                    options={formationOptions}
                    label={m.inst_new_reach_formation_label()}
                    variant="field"
                    density="default"
                    onValueChange={(v) => (reachFormation = v as Formation)}
                  />
                </div>
              {/if}
            </div>
          {/if}
          {#if reach === 'custom'}
            <CellPicker bind:cells={reachCells} />
          {/if}
        </div>
      {/if}

      {#if error}
        <div
          class="border-red-err/30 bg-red-err/10 text-red-err rounded-xl border px-4 py-3 text-sm"
        >
          {error}
        </div>
      {/if}

      <Button type="submit" disabled={submitting || !name.trim() || reachIncomplete} class="w-full">
        {submitting ? m.common_creating_label() : copy.submit}
      </Button>
    </form>
  {/if}
</PageContainer>
