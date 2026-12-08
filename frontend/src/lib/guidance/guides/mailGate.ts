import { mailTabMode } from '$lib/stores/appVersionCheck.svelte';

/**
 * The mail tab is switched on by the server: the ONE predicate the version's mail news and the
 * welcome tour both read. Kept apart from any version's news so the next version replaces that file
 * freely.
 */
export const mailTabIsOn = (): boolean => mailTabMode() === 'on';
