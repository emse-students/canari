import type { GameResults } from './gameTypes';

/** The localized words the summary needs, handed in by the caller so this module stays pure. */
export interface SummaryLabels {
  title: string;
  ranking: string;
  /** "N other participants": the lowest group is only counted, never named. */
  others: (count: number) => string;
  hiddenPlayers: (count: number) => string;
  question: (number: number) => string;
  answered: (count: number) => string;
  correct: (count: number) => string;
  typedHidden: (count: number) => string;
  /** A slider's right value and the margin that earned points. */
  sliderRight: (value: number, margin: number) => string;
  /** A pin question: how many pins landed inside the area and outside it; a drop pin: how many were dropped. */
  pinInside: (inside: number, outside: number) => string;
  pinsDropped: (count: number) => string;
  /** A scale's mean answer, and the net promoter score of its recommendation variant. */
  scaleAverage: (average: number) => string;
  nps: (nps: { promoters: number; passives: number; detractors: number; score: number }) => string;
  /** A brainstorm's idea and group counts, and one of its most voted groups. */
  brainstorm: (ideas: number, groups: number) => string;
  brainstormTop: (text: string, votes: number) => string;
  points: (points: number) => string;
  /** Shown for a player whose pseudonym the host hid (a ranked row with no name). */
  hiddenName: string;
}

/** One printed line: `heading` lines are drawn bold, `gap` adds space before it. */
export interface SummaryLine {
  text: string;
  heading?: boolean;
  gap?: boolean;
}

/**
 * The summary as plain lines, the single source the PDF and any on-screen preview draw from.
 * Everything comes from `GameResults`, which already left hidden text out and never ranks the lowest
 * group: nothing is added here that could bring either back (typed spellings print only the ones the
 * server still lists, and the hidden ones only as a count).
 */
export function summaryLines(results: GameResults, labels: SummaryLabels): SummaryLine[] {
  const lines: SummaryLine[] = [{ text: labels.title, heading: true }];
  results.questions.forEach((q) => {
    lines.push({
      text: `${labels.question(q.index + 1)} - ${q.question.prompt}`,
      heading: true,
      gap: true,
    });
    const r = q.reveal;
    lines.push({
      text: [labels.answered(r.answered), r.scored ? labels.correct(r.correctCount) : '']
        .filter(Boolean)
        .join(' · '),
    });
    if (r.kind === 'typed_answer' || r.kind === 'word_cloud' || r.kind === 'open_answer') {
      for (const t of r.typed ?? []) lines.push({ text: `${t.text} (${t.count})` });
      if (r.typedHidden) lines.push({ text: labels.typedHidden(r.typedHidden) });
    } else if (r.kind === 'slider') {
      const right = (r.correct as number[] | null)?.[0];
      if (right !== undefined) lines.push({ text: labels.sliderRight(right, r.margin ?? 0) });
    } else if (r.kind === 'pin') {
      lines.push({ text: labels.pinInside(r.counts?.[0] ?? 0, r.counts?.[1] ?? 0) });
    } else if (r.kind === 'drop_pin') {
      lines.push({ text: labels.pinsDropped(r.pins?.length ?? r.answered) });
    } else if (r.kind === 'scale') {
      if (r.average !== undefined) lines.push({ text: labels.scaleAverage(r.average) });
      if (r.nps) lines.push({ text: labels.nps(r.nps) });
      // One line per value, so the PDF holds the spread the screen shows.
      const first = q.question.min ?? 0;
      (r.counts ?? []).forEach((count, i) => lines.push({ text: `${first + i}: ${count}` }));
    } else if (r.kind === 'brainstorm') {
      // Counts and the groups that earned points; never an author (the server sends none).
      if (r.brainstorm) {
        lines.push({ text: labels.brainstorm(r.brainstorm.ideaCount, r.brainstorm.groupCount) });
        for (const g of r.brainstorm.top) {
          lines.push({ text: labels.brainstormTop(g.text, g.votes) });
        }
      }
    } else if (r.kind === 'ordering') {
      // The right order, each rank with how many players put the right item there.
      const items = q.question.items ?? [];
      (r.correct as number[] | null)?.forEach((pos, rank) =>
        lines.push({ text: `${rank + 1}. ${items[pos] ?? ''}: ${r.counts?.[rank] ?? 0}` })
      );
    } else if (r.counts && q.question.choices) {
      q.question.choices.forEach((c, i) => lines.push({ text: `${c}: ${r.counts?.[i] ?? 0}` }));
    }
  });
  lines.push({ text: labels.ranking, heading: true, gap: true });
  for (const p of results.ranking) {
    lines.push({ text: `${p.rank}. ${p.name || labels.hiddenName} - ${labels.points(p.points)}` });
  }
  if (results.othersCount) lines.push({ text: labels.others(results.othersCount), gap: true });
  if (results.hiddenPlayers) lines.push({ text: labels.hiddenPlayers(results.hiddenPlayers) });
  return lines;
}
