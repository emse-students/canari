// @vitest-environment happy-dom
/**
 * THE MAIL SIGN-IN: an address and a password (owner, 2026-11-29). The address is PREFILLED when the
 * device knows it and typed otherwise - never a forced MiConnect sign-in; an address off the school
 * domains is refused before the session is asked; a refused password is said under its field; the
 * MiConnect link appears only after the relay refused the account.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount, type ComponentProps } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { MailError } from '$lib/mail/mailErrors';
import { mailErrorText } from '$lib/mail/mailErrorText';
import MailSignIn from './MailSignIn.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

type SignInProps = ComponentProps<typeof MailSignIn>;

function render(props: Pick<SignInProps, 'address'> & Partial<SignInProps>): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailSignIn, {
    target,
    props: {
      reason: null,
      onSignIn: vi.fn(async () => {}),
      onActivate: vi.fn(async () => {}),
      ...props,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

/** Every field a reader could type text into. */
function textFields(root: HTMLElement): HTMLInputElement[] {
  return [...root.querySelectorAll('input')].filter((i) => i.type !== 'checkbox');
}

describe('MailSignIn', () => {
  /** The two text fields, in order. */
  function fields(root: HTMLElement) {
    const [mail, password] = textFields(root);
    return { mail, password };
  }

  function type(field: HTMLInputElement, value: string) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  }

  async function submit(root: HTMLElement) {
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await tick();
    await tick();
    flushSync();
  }

  it('the password has an eye that shows it and hides it again, named in Paraglide words', () => {
    const root = render({ address: null });
    const { password } = fields(root);
    const eye = root.querySelector<HTMLButtonElement>('[data-input-reveal]')!;
    expect(password.type).toBe('password');
    expect(eye.getAttribute('aria-label')).toBe(m.common_password_show());
    expect(eye.getAttribute('aria-pressed')).toBe('false');
    eye.click();
    flushSync();
    expect(password.type).toBe('text');
    // The name never changes, the state is `aria-pressed`; a revealed password is not learned.
    expect(eye.getAttribute('aria-label')).toBe(m.common_password_show());
    expect(eye.getAttribute('aria-pressed')).toBe('true');
    expect(password.getAttribute('spellcheck')).toBe('false');
    expect(password.getAttribute('autocapitalize')).toBe('none');
    expect(password.getAttribute('autocorrect')).toBe('off');
    eye.click();
    flushSync();
    expect(password.type).toBe('password');
    // The address field never gets one.
    expect(root.querySelectorAll('[data-input-reveal]')).toHaveLength(1);
  });

  it('two fields, the address PREFILLED from MiConnect and editable, wired for a password manager', () => {
    const root = render({ address: 'camille.martin@etu.emse.fr' });
    const { mail, password } = fields(root);
    expect(textFields(root).map((i) => i.type)).toEqual(['email', 'password']);
    expect(mail.value).toBe('camille.martin@etu.emse.fr');
    expect(mail.disabled).toBe(false);
    expect(mail.getAttribute('autocomplete')).toBe('username');
    expect(password.getAttribute('autocomplete')).toBe('current-password');
    expect(root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
    expect(root.querySelector('[data-mail-activate]')).toBeNull();
    expect(root.querySelector('[data-mail-privacy]')?.textContent?.trim()).toBe(
      m.mail_privacy_line()
    );
  });

  it('no address known: an EMPTY field to type, and no MiConnect sign-in forced', async () => {
    const onSignIn = vi.fn(async () => {});
    const onActivate = vi.fn(async () => {});
    const root = render({ address: null, onSignIn, onActivate });
    const { mail, password } = fields(root);
    expect(mail.value).toBe('');
    expect(root.querySelector('[data-mail-activate]')).toBeNull();
    type(mail, 'camille.martin@etu.emse.fr');
    type(password, 'secret');
    await submit(root);
    expect(onSignIn).toHaveBeenCalledWith('camille.martin@etu.emse.fr', 'secret', true);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it('an address off the school domains is said under the address, and the session is not asked', async () => {
    const onSignIn = vi.fn(async () => {});
    const root = render({ address: null, onSignIn });
    const { mail, password } = fields(root);
    type(mail, 'camille@gmail.com');
    type(password, 'secret');
    await submit(root);
    expect(onSignIn).not.toHaveBeenCalled();
    expect(root.textContent).toContain(
      m.mail_signin_address_invalid({ domains: '@etu.emse.fr, @emse.fr' })
    );
  });

  it('a refused password is said under the field, and the password is passed with the choice', async () => {
    const onSignIn = vi.fn(async () => {
      throw new MailError('bad_credentials', 'account.AUTH_FAILED');
    });
    const root = render({ address: 'camille.martin@etu.emse.fr', onSignIn });
    type(fields(root).password, 'not-it');
    root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    flushSync();
    await submit(root);
    expect(onSignIn).toHaveBeenCalledWith('camille.martin@etu.emse.fr', 'not-it', false);
    expect(root.textContent).toContain(mailErrorText('bad_credentials'));
    expect(root.querySelector('[data-mail-activate]')).toBeNull();
  });

  it('after the relay refused the account (4005), the MiConnect sign-in is offered, and runs on press', async () => {
    const onSignIn = vi.fn(async () => {
      throw new MailError('relay_not_eligible', 'relay-4005');
    });
    const onActivate = vi.fn(async () => {});
    const root = render({ address: 'camille.martin@etu.emse.fr', onSignIn, onActivate });
    type(fields(root).password, 'secret');
    await submit(root);
    expect(root.textContent).toContain(mailErrorText('relay_not_eligible'));
    const button = root.querySelector<HTMLButtonElement>('[data-mail-activate]')!;
    expect(button.textContent?.trim()).toBe(m.mail_activate_miconnect());
    button.click();
    expect(onActivate).toHaveBeenCalledOnce();
  });

  it('a prefill arriving later fills an UNTOUCHED field, and never overwrites what was typed', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const props = $state<SignInProps>({
      address: null,
      reason: null,
      onSignIn: vi.fn(async () => {}),
      onActivate: vi.fn(async () => {}),
    });
    const app = mount(MailSignIn, { target, props });
    mounted.push(() => void unmount(app));
    flushSync();
    const { mail } = fields(target);
    expect(mail.value).toBe('');
    props.address = 'camille.martin@etu.emse.fr';
    flushSync();
    expect(mail.value).toBe('camille.martin@etu.emse.fr');
    type(mail, 'camille@emse.fr');
    props.address = 'other.person@etu.emse.fr';
    flushSync();
    expect(mail.value).toBe('camille@emse.fr');
  });

  it('a 4005 met by a resume (relayRefused) shows the refusal and the MiConnect link at once', () => {
    const root = render({ address: 'camille.martin@etu.emse.fr', relayRefused: true });
    expect(root.textContent).toContain(mailErrorText('relay_not_eligible'));
    expect(root.querySelector('[data-mail-activate]')).not.toBeNull();
  });

  it('a sign-in pressed after a resume 4005 hides the refusal and the link while it runs', async () => {
    let finish!: () => void;
    const onSignIn = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const root = render({ address: 'camille.martin@etu.emse.fr', relayRefused: true, onSignIn });
    type(fields(root).password, 'secret');
    await submit(root);
    expect(onSignIn).toHaveBeenCalledOnce();
    expect(root.textContent).not.toContain(mailErrorText('relay_not_eligible'));
    expect(root.querySelector('[data-mail-activate]')).toBeNull();
    finish();
    await tick();
    flushSync();
    expect(root.textContent).not.toContain(mailErrorText('relay_not_eligible'));
    expect(root.querySelector('[data-mail-activate]')).toBeNull();
  });
});
