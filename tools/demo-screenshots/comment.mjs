#!/usr/bin/env bun
/**
 * Writes the body of THE comment of a pull request's visual diff (one comment, updated in place:
 * it is found by {@link MARKER}). The report it reads comes from a job that ran the pull request's
 * code, so it is DATA, never trusted: every name is checked against the screens this file's own
 * checkout knows ({@link isShotName}) before it reaches the markdown or a URL.
 *
 * `bun comment.mjs --report report.json --images-base <url> --run-url <url> [--note <text>]`
 * `bun comment.mjs --crashed --run-url <url>`
 */
import { readFileSync } from 'node:fs';
import { SCREENS } from './screens.mjs';
import { VIEWPORTS } from './session.mjs';

/** The hidden line that identifies the comment to update. */
export const MARKER = '<!-- canari-visual-diff -->';

/** The human title of each screen, for the comment (French: it is read by the school's contributors). */
const TITLES = {
  feed: 'Fil',
  chats: 'Discussions',
  'chat-open': 'Conversation ouverte',
  community: 'Communauté',
  agenda: 'Événements',
  association: 'Association',
  forms: 'Formulaires',
  mail: 'Mail',
  settings: 'Réglages',
  games: 'Jeux',
};

/** Whether `file` is the name of a shot this tool can take: `<screen>-<light|dark>-<phone|desktop>.png`. */
export function isShotName(file) {
  const m = /^([a-z-]+)-(light|dark)-(phone|desktop)\.png$/.exec(file);
  return !!m && SCREENS.some((s) => s.name === m[1]) && m[3] in VIEWPORTS;
}

/** `Fil · sombre · téléphone` for a shot name. */
export function labelOf(file) {
  const [, screen, theme, viewport] = /^([a-z-]+)-(light|dark)-(phone|desktop)\.png$/.exec(file);
  return `${TITLES[screen] ?? screen} · ${theme === 'dark' ? 'sombre' : 'clair'} · ${viewport === 'phone' ? 'téléphone' : 'ordinateur'}`;
}

/**
 * The markdown of the comment. Only screens that differ are drawn, each as a before and an after.
 * @param {{differing: string[], identical: number, missing: string[]}} report
 * @param {{imageUrl: (side: 'before'|'after', name: string) => string, runUrl: string, note?: string, published?: Set<string>}} opts
 *   `published` holds `side/name` of every picture the publisher actually put on the branch: a picture
 *   it skipped (too large, not a PNG, missing) is never embedded, the cell says "image absente".
 */
export function renderComment(report, { imageUrl, runUrl, note, published }) {
  const cell = (side, name) =>
    !published || published.has(`${side}/${name}`)
      ? `<img src="${imageUrl(side, name)}" width="320">`
      : 'image absente';
  // The report is data from the pull request's job: a count that is not a plain number must not be
  // written into the comment.
  if (!Number.isInteger(report.identical) || report.identical < 0) {
    throw new Error('the report has an invalid identical count');
  }
  const differing = report.differing.filter(isShotName);
  const oneSided = report.missing.filter(isShotName);
  const lines = [MARKER, '### Différences visibles (mode démo)', ''];
  if (differing.length === 0 && oneSided.length === 0) {
    lines.push(`Aucune différence visible sur les ${report.identical} captures comparées.`);
  } else {
    lines.push(
      `${differing.length + oneSided.length} capture(s) sur ${report.identical + differing.length + oneSided.length} montrent une différence entre la base et cette branche. Les autres sont identiques.`,
      ''
    );
    for (const name of differing) {
      lines.push(`<details><summary>${labelOf(name)}</summary>`, '');
      lines.push('| Avant | Après |', '| --- | --- |');
      lines.push(`| ${cell('before', name)} | ${cell('after', name)} |`, '', '</details>', '');
    }
  }
  if (oneSided.length) {
    lines.push('', `Présentes d'un seul côté (écran ajouté ou retiré) : ${oneSided.map(labelOf).join(', ')}.`);
  }
  if (note) lines.push('', note);
  lines.push('', `<sub>Captures du mode démo, données fictives, horloge figée. [Détail du run](${runUrl}).</sub>`);
  return lines.join('\n');
}

/** The comment left when the base predates the demo: there is nothing to compare it with yet. */
export function renderNoBase(runUrl) {
  return [
    MARKER,
    '### Différences visibles (mode démo)',
    '',
    `La base n'a pas encore le mode démo : aucune comparaison possible pour l'instant. [Voir le run](${runUrl}).`,
  ].join('\n');
}

/** The comment left when the tool itself failed: a crash is reported, never a silent absence. */
export function renderCrash(runUrl) {
  return [
    MARKER,
    '### Différences visibles (mode démo)',
    '',
    `L'outil de captures a échoué : aucune comparaison n'a pu être faite. [Voir le run](${runUrl}). Ce contrôle ne bloque pas la fusion.`,
  ].join('\n');
}

if (import.meta.main) {
  const arg = (n, d = '') => {
    const at = process.argv.indexOf(`--${n}`);
    return at > -1 ? process.argv[at + 1] : d;
  };
  const runUrl = arg('run-url');
  if (process.argv.includes('--names')) {
    // The shot names of a report that this checkout accepts, one per line: what may be published.
    const names = JSON.parse(readFileSync(arg('names'), 'utf8')).differing ?? [];
    process.stdout.write(names.filter(isShotName).join('\n'));
  } else if (process.argv.includes('--no-base')) {
    process.stdout.write(renderNoBase(runUrl));
  } else if (process.argv.includes('--crashed')) {
    process.stdout.write(renderCrash(runUrl));
  } else {
    const report = JSON.parse(readFileSync(arg('report'), 'utf8'));
    const base = arg('images-base');
    // The publisher's list of what it really put on the branch; without one every picture is trusted.
    const publishedFile = arg('published');
    const published = publishedFile
      ? new Set(readFileSync(publishedFile, 'utf8').split('\n').filter(Boolean))
      : undefined;
    process.stdout.write(
      renderComment(report, {
        imageUrl: (side, name) => `${base}/${side}/${name}`,
        runUrl,
        note: arg('note') || undefined,
        published,
      })
    );
  }
}
