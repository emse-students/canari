// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Log } from '$lib/utils/Log';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import {
  asMailFont,
  MAIL_FONT_STACKS,
  MAIL_FONTS,
  mailEditorFontStack,
  mailFontPicked,
  mailFontStack,
  readMailFont,
  writeMailFont,
} from './mailFont';

beforeEach(() => localStorage.clear());

describe('the typeface of a sent mail', () => {
  it('default sets no font-family; every other choice has a stack', () => {
    expect(mailFontStack('default')).toBeNull();
    expect(mailFontStack(undefined)).toBeNull();
    for (const font of MAIL_FONTS.filter((f) => f !== 'default')) {
      expect(mailFontStack(font)).toBe(MAIL_FONT_STACKS[font as keyof typeof MAIL_FONT_STACKS]);
    }
  });

  it('carries no font file: a stack is names only', () => {
    for (const stack of Object.values(MAIL_FONT_STACKS))
      expect(stack).not.toMatch(/url\(|@font-face|\.woff/);
  });

  it("the Canari stack starts with the app's own --font-body", () => {
    const css = readFileSync(resolve(__dirname, '../../app.css'), 'utf8');
    const body = /--font-body:\s*([^;]+);/.exec(css)![1];
    const lead = body.split(',').slice(0, 5).join(',');
    expect(MAIL_FONT_STACKS.canari.startsWith(lead)).toBe(true);
  });

  it('persists per account; an account that never chose opens on canari and has not picked', () => {
    expect(readMailFont('u1')).toBe('canari');
    expect(mailFontPicked('u1')).toBe(false);
    writeMailFont('u1', 'serif');
    expect(localStorage.getItem(ACCOUNT_KEY.mailComposeFont('u1'))).toBe('serif');
    expect(readMailFont('u1')).toBe('serif');
    expect(mailFontPicked('u1')).toBe(true);
    expect(readMailFont('u2')).toBe('canari');
    writeMailFont('u1', 'default');
    expect(readMailFont('u1')).toBe('default');
  });

  it('the editing surface always has a stack: the choice, or the system face for default', () => {
    expect(mailEditorFontStack('serif')).toBe(MAIL_FONT_STACKS.serif);
    expect(mailEditorFontStack('canari')).toBe(MAIL_FONT_STACKS.canari);
    expect(mailEditorFontStack('default')).toBe('system-ui, sans-serif');
  });

  it('a stale or hand-edited value reads as the default', () => {
    localStorage.setItem(ACCOUNT_KEY.mailComposeFont('u1'), 'comic-sans');
    expect(readMailFont('u1')).toBe('canari');
    expect(asMailFont('comic-sans')).toBeNull();
  });

  it('a tampered value (a style break-out) falls back to the default, and says so', () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    localStorage.setItem(ACCOUNT_KEY.mailComposeFont('u1'), 'x;background:url(//e.example)');
    const font = readMailFont('u1');
    expect(font).toBe('canari');
    expect(mailFontPicked('u1')).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0][1])).not.toContain('e.example');
    warn.mockRestore();
  });

  it('every choice survives a write then a read, and every choice leaves its key', () => {
    for (const font of MAIL_FONTS) {
      writeMailFont('u1', font);
      expect(readMailFont('u1')).toBe(font);
      expect(localStorage.getItem(ACCOUNT_KEY.mailComposeFont('u1'))).toBe(font);
    }
  });
});

describe('the typeface read back from a saved draft', () => {
  it('finds each stack the composer writes, whatever quote style the server gives back', async () => {
    const { fontOfHtml } = await import('./mailFont');
    for (const font of ['canari', 'sans', 'serif', 'mono'] as const) {
      const stack = MAIL_FONT_STACKS[font];
      expect(fontOfHtml(`<div style="font-family:${stack}"><div>x</div></div>`)).toBe(font);
      const encoded = stack.replace(/'/g, '&#39;');
      expect(fontOfHtml(`<div style="font-family: ${encoded};">x</div>`)).toBe(font);
    }
  });

  it('says default for no html, no wrapper, or a stack this app did not write', async () => {
    const { fontOfHtml } = await import('./mailFont');
    expect(fontOfHtml(null)).toBe('default');
    expect(fontOfHtml('<div dir="auto">x</div>')).toBe('default');
    expect(fontOfHtml('<div style="font-family:Comic Sans MS">x</div>')).toBe('default');
  });
});
