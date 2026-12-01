/**
 * THE SYSTEM ACTOR - ONE MODULE (owner, 2026-12-01). A notice no person acted on is written by the
 * platform: actor id `system`, name "Canari". Its picture is the Canari mark and never initials
 * built from the word (docs/wiki/frontend/system-actor-avatar.md), which is why every writer must
 * name BOTH halves from here - an empty `actorId` beside the name "Canari" drew "CA"
 * (`system-actor.spec.ts` fails on a writer that names one without the other).
 */

/**
 * The name a notification gives as its actor when no PERSON acted on the reader - the platform
 * itself: an admin answering a profile correction for it, a form reminder, a payment provider's
 * answer. One constant, so every such row names the platform the same way.
 */
export const SYSTEM_ACTOR_NAME = 'Canari';

/** The `actorId` of a notice no person acted on - the platform. */
export const SYSTEM_ACTOR_ID = 'system';
