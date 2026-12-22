import {
  getAccountSuspension,
  onAccountSuspensionChange,
  type AccountSuspensionDetails,
} from '$lib/stores/accountSuspension';

/**
 * The page's reactive mirror of `accountSuspension.ts`. The store itself stays a plain module
 * because the MLS worker reaches it and a rune module dies there; only what draws imports this one.
 */
let mirror = $state<AccountSuspensionDetails | null>(getAccountSuspension());
onAccountSuspensionChange((next) => {
  mirror = next;
});

/** The suspension to draw, reactively, or null when the account is not suspended as far as this run knows. */
export function suspensionToDraw(): AccountSuspensionDetails | null {
  return mirror;
}
