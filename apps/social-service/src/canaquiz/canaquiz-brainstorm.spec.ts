import {
  autoGroup,
  brainstormReveal,
  groupsOf,
  hostViewIsStale,
  ideaKey,
  judgeIdeas,
  judgeVotes,
  nearIdentical,
  topGroups,
  type IdeaRow,
} from './canaquiz-brainstorm';

const idea = (
  id: string,
  playerId: string,
  text: string,
  groupId: number,
  hidden = false
): IdeaRow => ({
  id,
  playerId,
  text,
  groupId,
  hidden,
});

describe('the comparison form of an idea', () => {
  it('ignores case, accents, punctuation and repeated spaces', () => {
    expect(ideaKey('  Soirée   PIZZA!! ')).toBe('soiree pizza');
  });
});

describe('near-identical ideas', () => {
  it('merges equal keys and keys one edit apart when both are long enough', () => {
    expect(nearIdentical('pizza night', 'pizza nigh')).toBe(true); // deletion
    expect(nearIdentical('pizza night', 'pizza nighty')).toBe(true); // insertion
    expect(nearIdentical('pizza night', 'pizzo night')).toBe(true); // substitution
    expect(nearIdentical('pizza night', 'pizza nigth')).toBe(false); // a swap is two edits
  });

  it('keeps short words apart: one letter is half a word', () => {
    expect(nearIdentical('chat', 'chap')).toBe(false);
    expect(nearIdentical('chat', 'chat')).toBe(true);
    expect(nearIdentical('films', 'filmy')).toBe(true); // 5 letters: the first that may differ
  });

  it('groups transitively, and the earliest idea names the group', () => {
    const keys = ['karaoke', 'pizza night', 'pizza nigh', 'pizza nighx', 'karaoke'];
    expect(autoGroup(keys)).toEqual([0, 1, 1, 1, 0]);
  });

  it('leaves an idea with an empty key in a group of its own', () => {
    expect(autoGroup(['', 'a', ''])).toEqual([0, 1, 2]);
  });
});

describe('what a player sends', () => {
  it('takes 1 to 5 ideas, drops blanks and a repeat of the same player', () => {
    expect(judgeIdeas({ ideas: [' A  b ', 'a B', '  ', '...', 'C'] })).toEqual(['A b', 'C']);
  });

  it('refuses 6 ideas, a long idea, a non-string, nothing usable and a wrong shape', () => {
    expect(judgeIdeas({ ideas: ['1', '2', '3', '4', '5', '6'] })).toBeNull();
    expect(judgeIdeas({ ideas: ['x'.repeat(101)] })).toBeNull();
    expect(judgeIdeas({ ideas: [3] })).toBeNull();
    expect(judgeIdeas({ ideas: ['  '] })).toBeNull();
    expect(judgeIdeas({ ideas: [] })).toBeNull();
    expect(judgeIdeas('x')).toBeNull();
  });

  it('counts an emoji idea as one character', () => {
    expect(judgeIdeas({ ideas: ['🍕'.repeat(100)] })).toHaveLength(1);
  });

  it('takes 1 to 3 distinct whole group ids as votes', () => {
    expect(judgeVotes({ groups: [0, 4] })).toEqual([0, 4]);
    expect(judgeVotes({ groups: [1, 1] })).toBeNull();
    expect(judgeVotes({ groups: [1, 2, 3, 4] })).toBeNull();
    expect(judgeVotes({ groups: [-1] })).toBeNull();
    expect(judgeVotes({ groups: [1.5] })).toBeNull();
    expect(judgeVotes({ groups: [] })).toBeNull();
  });
});

describe('groups, tally and top', () => {
  const ideas = [
    idea('1', 'a', 'Pizza', 0),
    idea('2', 'b', 'pizza', 0),
    idea('3', 'a', 'Karaoke', 2),
    idea('4', 'c', 'Rude', 3, true),
    idea('5', 'c', 'Escape', 4),
    idea('6', 'd', 'Quiz', 5),
    idea('7', 'e', 'Hike', 6),
  ];

  it('lists visible groups with their authors and drops a group whose every idea is hidden', () => {
    const groups = groupsOf(ideas);
    expect(groups.map((g) => g.groupId)).toEqual([0, 2, 4, 5, 6]);
    expect(groups[0]).toMatchObject({ text: 'Pizza', ideaIds: ['1', '2'], authors: ['a', 'b'] });
  });

  it('takes the three most voted groups, ties broken by group id, none without a vote', () => {
    const votes = [
      { playerId: 'x', groupId: 0 },
      { playerId: 'y', groupId: 0 },
      { playerId: 'x', groupId: 6 },
      { playerId: 'y', groupId: 5 },
      { playerId: 'z', groupId: 4 },
      { playerId: 'z', groupId: 2 },
    ];
    expect(topGroups(groupsOf(ideas), votes).map((g) => [g.groupId, g.votes])).toEqual([
      [0, 2],
      [2, 1],
      [4, 1],
    ]);
    expect(topGroups(groupsOf(ideas), [])).toEqual([]);
  });

  it('reveals counts and the top without naming an author', () => {
    const reveal = brainstormReveal(ideas, [{ playerId: 'x', groupId: 0 }]);
    expect(reveal).toEqual({
      ideaCount: 6,
      groupCount: 5,
      top: [{ groupId: 0, text: 'Pizza', votes: 1, ideaCount: 2 }],
    });
    expect(JSON.stringify(reveal)).not.toContain('"a"');
  });
});

describe('hostViewIsStale', () => {
  it('compares the status alone when an older client sends no step', () => {
    expect(hostViewIsStale('question', undefined, 'question', 'group')).toBe(false);
    expect(hostViewIsStale('question', undefined, 'reveal', null)).toBe(true);
  });

  it('refuses a tap on a brainstorm step the game already left', () => {
    expect(hostViewIsStale('question', 'collect', 'question', 'group')).toBe(true);
    expect(hostViewIsStale('question', 'group', 'question', 'vote')).toBe(true);
    expect(hostViewIsStale('question', 'group', 'question', 'group')).toBe(false);
  });

  it('refuses a step sent for a game that has none', () => {
    expect(hostViewIsStale('question', 'vote', 'question', null)).toBe(true);
    expect(hostViewIsStale('reveal', 'vote', 'reveal', null)).toBe(true);
  });
});
