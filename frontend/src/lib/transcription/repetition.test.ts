import { describe, expect, it } from 'vitest';
import { collapseRepetitions } from './repetition';

describe('collapseRepetitions', () => {
  it('collapses a looped phrase to one occurrence and keeps what follows', () => {
    const looped = 'Voila, ' + 'tu te remetras, '.repeat(12) + 'fin du message.';
    expect(collapseRepetitions(looped)).toBe('Voila, tu te remetras, fin du message.');
  });

  it('collapses a single looped word', () => {
    expect(collapseRepetitions('une fois '.repeat(1) + 'une fois '.repeat(30))).toBe('une fois');
  });

  it('keeps speech that repeats up to three times', () => {
    expect(collapseRepetitions('tres tres tres bien')).toBe('tres tres tres bien');
    expect(collapseRepetitions('non non non')).toBe('non non non');
  });

  it('ignores case and punctuation when comparing, and keeps the first spelling', () => {
    expect(collapseRepetitions('Oui. oui, OUI! oui? merci')).toBe('Oui. merci');
  });

  it('leaves ordinary text and the empty string alone', () => {
    expect(collapseRepetitions('Bonjour tout le monde, comment ca va ?')).toBe(
      'Bonjour tout le monde, comment ca va ?'
    );
    expect(collapseRepetitions('')).toBe('');
  });
});
