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

  it('persists per account, and default clears the key', () => {
    expect(readMailFont('u1')).toBe('default');
    writeMailFont('u1', 'serif');
    expect(localStorage.getItem(ACCOUNT_KEY.mailComposeFont('u1'))).toBe('serif');
    expect(readMailFont('u1')).toBe('serif');
    expect(readMailFont('u2')).toBe('default');
    writeMailFont('u1', 'default');
    expect(localStorage.getItem(ACCOUNT_KEY.mailComposeFont('u1'))).toBeNull();
  });

  it('a stale or hand-edited value reads as the default', () => {
    localStorage.setItem(ACCOUNT_KEY.mailComposeFont('u1'), 'comic-sans');
    expect(readMailFont('u1')).toBe('default');
    expect(asMailFont('comic-sans')).toBeNull();
  });

  it('a tampered value (a style break-out) falls back to the default, and says so', () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    localStorage.setItem(ACCOUNT_KEY.mailComposeFont('u1'), 'x;background:url(//e.example)');
    const font = readMailFont('u1');
    expect(font).toBe('default');
    expect(mailFontStack(font)).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0][1])).not.toContain('e.example');
    warn.mockRestore();
  });

  it('every choice survives a write then a read, and only default leaves no key', () => {
    for (const font of MAIL_FONTS) {
      writeMailFont('u1', font);
      expect(readMailFont('u1')).toBe(font);
      expect(localStorage.getItem(ACCOUNT_KEY.mailComposeFont('u1')) === null).toBe(
        font === 'default'
      );
    }
  });
});
