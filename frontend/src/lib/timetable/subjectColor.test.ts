import { describe, expect, it } from 'vitest';
import { SUBJECT_PALETTE_SIZE, subjectColor, subjectKey, subjectSlot } from './subjectColor';

describe('the subject key', () => {
  it('collapses the session kinds and the teacher onto one subject', () => {
    const keys = [
      "Cours PROCEDES POUR L'ENERGIE - Anne Dupont",
      "Examen écrit PROCEDES POUR L'ENERGIE",
      "Conférence PROCEDES POUR L'ENERGIE - Paul Martin",
      "TD Procédés pour l'énergie - groupe B",
      "Tutorat de procedes pour l'energie",
    ].map(subjectKey);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBe('procedes pour l energie');
  });

  it('strips stacked kinds, and keeps a title that is only a kind', () => {
    expect(subjectKey('TP TD Optique')).toBe('optique');
    expect(subjectKey('Examen')).toBe('examen');
  });

  it('does not strip a kind that is only the start of a word', () => {
    expect(subjectKey('Tpe de physique')).toBe('tpe de physique');
    expect(subjectKey('Courses et logistique')).toBe('courses et logistique');
  });
});

describe('the subject colour', () => {
  it('is the same for the same subject, whatever its kind', () => {
    expect(subjectColor('Cours Algebre - X')).toBe(subjectColor('TD ALGEBRE'));
    expect(subjectColor('Cours Algebre')).toBe(subjectColor('Cours Algebre'));
  });

  it('is a token of the palette', () => {
    expect(subjectColor('Thermodynamique')).toMatch(/^var\(--color-subject-[1-8]\)$/);
  });

  it('usually differs between subjects', () => {
    const subjects = [
      'Algebre',
      'Thermodynamique',
      'Mecanique des fluides',
      'Anglais',
      'Procedes pour l energie',
      'Electronique',
      'Chimie organique',
      'Gestion de projet',
    ];
    const slots = new Set(subjects.map((s) => subjectSlot(subjectKey(s))));
    expect(slots.size).toBeGreaterThanOrEqual(4);
    expect([...slots].every((s) => s >= 1 && s <= SUBJECT_PALETTE_SIZE)).toBe(true);
  });

  it('is pinned: a colour must not move between releases', () => {
    expect(subjectSlot('algebre')).toBe(subjectSlot('algebre'));
    expect(subjectSlot('algebre')).toBe(
      ((): number => {
        let h = 0x811c9dc5;
        for (const c of 'algebre') h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
        return (h % SUBJECT_PALETTE_SIZE) + 1;
      })()
    );
  });

  it('takes an override before the hash, and ignores one outside the palette', () => {
    const base = subjectSlot('algebre');
    const other = (base % SUBJECT_PALETTE_SIZE) + 1;
    expect(subjectSlot('algebre', { algebre: other })).toBe(other);
    expect(subjectColor('Cours Algebre', { algebre: other })).toBe(`var(--color-subject-${other})`);
    expect(subjectSlot('algebre', { algebre: 99 })).toBe(base);
  });
});
