/**
 * WHETHER THE FILL PAGE ASKS FOR THE CALLER'S CHANGEABLE ANSWERS (forms.md, "A respondent changes
 * their own answer"): the form allows it, is not anonymous, and the caller is signed in. Every estate
 * serves the routes since the 1.12.0 floor, so no capability is read any more
 * (docs/wiki/legacy-compatibility.md, retired table).
 */
export function offersAnswerEdit(
  form: { allowAnswerEdit?: boolean; anonymous?: boolean },
  signedIn: boolean
): boolean {
  return !!form.allowAnswerEdit && !form.anonymous && signedIn;
}
