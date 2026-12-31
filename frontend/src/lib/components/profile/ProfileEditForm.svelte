<script lang="ts">
  import { lastPromoYear } from '$lib/pricing/criteriaOptions';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Select from '$lib/components/ui/Select.svelte';
  /**
   * The admin's form for a person's whole MiConnect profile (D10): campus, every cursus entry, the
   * posts and both names. It saves through `PUT /users/:id/profile`, which writes MiConnect first;
   * with a `requestId` the save is the ANSWER to that correction request.
   */
  import { Plus, Trash2, LoaderCircle } from '@lucide/svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { formationsOfCampus } from '$lib/grid/campusGrid.svelte';
  import {
    CAMPUSES,
    POSTS,
    campusLabel,
    formationLabel,
    postLabel,
    type Campus,
    type CursusEntry,
    type Post,
  } from '$lib/profile/miconnectProfile';
  import {
    profileErrorMessage,
    saveProfile,
    type ProfileEditInput,
  } from '$lib/profile/profileEdit';

  interface Props {
    /** The person being edited, as `GET /users/:id` serves them. */
    person: {
      id: string;
      displayName: string | null;
      firstName: string | null;
      lastName: string | null;
      campus?: Campus | null;
      cursus?: CursusEntry[];
      posts?: Post[];
    };
    /** The correction request this edit answers, when it comes from the queue. */
    requestId?: string;
    onSaved: () => void;
    onClose: () => void;
  }

  let { person, requestId, onSaved, onClose }: Props = $props();

  // The form is a COPY: nothing reaches the server until Save, and a cancelled edit leaves no trace.
  // The props are read once, on purpose - the form is mounted per edit and does not follow them.
  /* svelte-ignore state_referenced_locally */
  let campus = $state<Campus>(person.campus ?? CAMPUSES[0] ?? '');
  // An entry stored before migration core-053 has no campus of its own: it takes the account's.
  /* svelte-ignore state_referenced_locally */
  let cursus = $state<CursusEntry[]>(
    (person.cursus ?? []).map((c) => ({ ...c, campus: c.campus ?? person.campus ?? undefined }))
  );
  /* svelte-ignore state_referenced_locally */
  let posts = $state<Post[]>([...(person.posts ?? [])]);
  /* svelte-ignore state_referenced_locally */
  let firstName = $state(person.firstName ?? '');
  /* svelte-ignore state_referenced_locally */
  let lastName = $state(person.lastName ?? '');
  let saving = $state(false);
  let error = $state('');

  /** The grid's first couple on the person's campus: a new entry offers only couples that exist. */
  function addCursus() {
    const entryCampus = campus || CAMPUSES[0] || '';
    const formation = formationsOfCampus(entryCampus)[0] ?? '';
    Log.d('profile.edit', `add cursus ${formation}@${entryCampus}`);
    cursus = [...cursus, { formation, promo: lastPromoYear(), campus: entryCampus }];
  }

  /** An entry's campus changed: its formation must still be attached there, or it moves to one that is. */
  function setEntryCampus(entry: CursusEntry, next: string) {
    entry.campus = next;
    const offered = formationsOfCampus(next);
    if (!offered.includes(entry.formation)) {
      Log.d('profile.edit', `formation ${entry.formation} not attached to ${next}: reset`);
      entry.formation = offered[0] ?? '';
    }
  }

  function togglePost(post: Post) {
    posts = posts.includes(post) ? posts.filter((p) => p !== post) : [...posts, post];
  }

  async function save() {
    saving = true;
    error = '';
    const input: ProfileEditInput = {
      campus,
      cursus: cursus.map((c) => ({
        formation: c.formation,
        promo: Number(c.promo),
        campus: c.campus,
      })),
      posts,
      firstName,
      lastName,
    };
    try {
      await saveProfile(person.id, input, requestId);
      onSaved();
    } catch (err) {
      Log.d('profile.edit failed', err);
      error = profileErrorMessage(err);
    } finally {
      saving = false;
    }
  }
</script>

<Modal
  variant="form"
  open
  title={m.profile_edit_title({ name: person.displayName ?? person.id })}
  {onClose}
>
  <form
    class="space-y-5"
    onsubmit={(e) => {
      e.preventDefault();
      void save();
    }}
  >
    <div class="grid grid-cols-2 gap-3">
      <Input label={m.profile_edit_first_name()} bind:value={firstName} maxlength="100" required />
      <Input label={m.profile_edit_last_name()} bind:value={lastName} maxlength="100" required />
    </div>

    <Select
      label={m.profile_edit_campus()}
      value={campus}
      options={CAMPUSES.map((c) => ({ value: c, label: campusLabel(c) }))}
      onValueChange={(v) => (campus = v as Campus)}
    />

    <fieldset class="space-y-2">
      <legend class="text-xs font-semibold">{m.profile_edit_cursus()}</legend>
      {#each cursus as entry, i (i)}
        <div class="flex items-center gap-2">
          <Select
            class="min-w-0 flex-1"
            accessibleName={m.profile_edit_cursus_campus()}
            value={entry.campus ?? ''}
            options={CAMPUSES.map((c) => ({ value: c, label: campusLabel(c) }))}
            onValueChange={(v) => setEntryCampus(entry, v)}
          />
          <Select
            class="min-w-0 flex-1"
            accessibleName={m.profile_edit_formation()}
            value={entry.formation}
            options={formationsOfCampus(entry.campus ?? '').map((f) => ({
              value: f,
              label: formationLabel(f),
            }))}
            onValueChange={(v) => (entry.formation = v)}
          />
          <Input
            class="w-28"
            type="number"
            min="1900"
            max="2100"
            bind:value={entry.promo}
            aria-label={m.profile_edit_promo()}
          />
          <Button
            variant="bare"
            type="button"
            class="ui-icon-button text-text-muted rounded-xl hover:bg-black/5 dark:hover:bg-white/5"
            onclick={() => (cursus = cursus.filter((_, j) => j !== i))}
            title={m.profile_edit_remove_cursus()}
          >
            <Trash2 size={16} />
          </Button>
        </div>
      {/each}
      <Button
        variant="bare"
        type="button"
        class="text-text-muted flex items-center gap-1 text-xs font-semibold hover:underline"
        onclick={addCursus}
      >
        <Plus size={14} />
        {m.profile_edit_add_cursus()}
      </Button>
    </fieldset>

    <fieldset class="space-y-2">
      <legend class="text-xs font-semibold">{m.profile_edit_posts()}</legend>
      <div class="flex flex-wrap gap-3">
        {#each POSTS as p (p)}
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={posts.includes(p)} onchange={() => togglePost(p)} />
            {postLabel(p)}
          </label>
        {/each}
      </div>
    </fieldset>

    {#if error}
      <div class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-3 text-sm">
        {error}
      </div>
    {/if}

    <div class="flex justify-end gap-2">
      <Button variant="ghost" onclick={onClose}>
        {m.common_cancel_button()}
      </Button>
      <Button variant="primary" type="submit" disabled={saving}>
        {#if saving}<LoaderCircle size={14} class="animate-spin" />{/if}
        {requestId ? m.profile_edit_save_and_answer() : m.common_save_button()}
      </Button>
    </div>
  </form>
</Modal>
