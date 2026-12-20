/** The most dossier ids a referent device is told to forget, or may confirm, in one request. */
export const FORGET_PAGE = 256;

/** A dossier a device confirms it forgot, with the generation it was listed under. */
export interface ForgottenRef {
  id: string;
  generation: string;
}
