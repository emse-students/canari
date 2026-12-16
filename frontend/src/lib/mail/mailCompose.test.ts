// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';
import {
  composeDirty,
  composeSent,
  emptyMessage,
  escapeHtml,
  formatAddress,
  forwardMessage,
  htmlToText,
  mailtoMessage,
  quoteLines,
  replyMessage,
  bodyWithoutQuote,
  joinQuote,
  quoteForDisplay,
  splitQuote,
} from './mailCompose';
import type { MailMessage } from './mailTypes';

/** Reply, reply-all and forward: recipients, subject, the quote, and what the message answers. */

const ME = 'me@etu.emse.fr';
const SELF = { address: ME, aliases: ['me@emse.fr'] };

function original(overrides: Partial<MailMessage> = {}): MailMessage {
  return {
    id: '40',
    conversationId: '-40',
    folderId: '2',
    subject: 'Exam',
    fragment: 'frag',
    date: Date.UTC(2026, 10, 27, 9, 30),
    from: { address: 'prof@emse.fr', name: 'Prof' },
    to: [
      { address: ME, name: 'Me' },
      { address: 'bob@etu.emse.fr', name: null },
    ],
    cc: [
      { address: 'carol@etu.emse.fr', name: null },
      { address: 'PROF@emse.fr', name: null },
    ],
    replyTo: [],
    flags: {
      unread: false,
      flagged: false,
      attachment: true,
      replied: false,
      forwarded: false,
      draft: false,
    },
    messageIdHeader: '<abc@x>',
    html: null,
    text: 'line 1\n> earlier',
    attachments: [
      {
        messageId: '40',
        part: '2',
        filename: 'a.pdf',
        contentType: 'application/pdf',
        size: 1,
        contentId: null,
        inline: false,
      },
    ],
    ...overrides,
  };
}

describe('replyMessage', () => {
  it('answers the sender, prefixes the subject once, quotes the text and names the original', () => {
    setLocale('en', { reload: false });
    const reply = replyMessage(original(), 'reply', SELF);
    expect(reply.to).toEqual([{ address: 'prof@emse.fr', name: 'Prof' }]);
    expect(reply.cc).toEqual([]);
    expect(reply.subject).toBe('Re: Exam');
    expect(replyMessage(original({ subject: 'RE: Exam' }), 'reply', SELF).subject).toBe('RE: Exam');
    expect(reply.text).toMatch(/^\n\nOn .+, Prof <prof@emse\.fr> wrote:\n> line 1\n>> earlier$/);
    expect(reply.html).toContain('<blockquote type="cite">line 1<br>&gt; earlier</blockquote>');
    expect(reply.origin).toEqual({ kind: 'reply', messageId: '40', messageIdHeader: '<abc@x>' });
    expect(reply.forwardedParts).toEqual([]);
  });

  it('the attribution is in the app locale', () => {
    setLocale('fr', { reload: false });
    expect(replyMessage(original(), 'reply', SELF).text).toContain('a écrit :');
  });

  it('reply-all adds the other recipients, without self or duplicates (case aside)', () => {
    const reply = replyMessage(original(), 'reply_all', {
      address: 'ME@etu.emse.fr',
      aliases: [],
    });
    expect(reply.to.map((a) => a.address)).toEqual(['prof@emse.fr']);
    expect(reply.cc.map((a) => a.address)).toEqual(['bob@etu.emse.fr', 'carol@etu.emse.fr']);
  });

  it('goes to Reply-To when the original named one, and to its recipients when self sent it', () => {
    const list = { address: 'list@emse.fr', name: null };
    expect(replyMessage(original({ replyTo: [list] }), 'reply', SELF).to).toEqual([list]);
    const fromSelf = original({ from: { address: ME, name: null } });
    expect(replyMessage(fromSelf, 'reply', SELF).to.map((a) => a.address)).toEqual([
      'bob@etu.emse.fr',
    ]);
  });

  it('quotes an HTML-only original as text too', () => {
    const reply = replyMessage(
      original({ text: null, html: '<p>Hello&nbsp;<b>you</b></p><script>x()</script><p>2</p>' }),
      'reply',
      SELF
    );
    expect(reply.text).toContain('> Hello you\n> 2');
    expect(reply.html).toContain('<blockquote type="cite">Hello you<br>2</blockquote>');
    expect(reply.html).not.toContain('<p>');
  });

  it('never quotes the server HTML: remote images and markup stay out of the reply (M9)', () => {
    const reply = replyMessage(
      original({
        text: null,
        html: '<p>Hi <img dfsrc="https://tracker.example/p.gif"><a href="x">link</a></p>',
      }),
      'reply',
      SELF
    );
    expect(reply.html).not.toContain('dfsrc');
    expect(reply.html).not.toContain('<img');
    expect(reply.html).not.toContain('<a ');
    expect(reply.html).toContain('Hi link');
  });

  it('an alias of the account counts as the account: from-self and reply-all (M10)', () => {
    const viaAlias = original({
      from: { address: 'ME@emse.fr', name: null },
      to: [{ address: 'bob@etu.emse.fr', name: null }],
      cc: [{ address: 'me@emse.fr', name: null }],
    });
    expect(replyMessage(viaAlias, 'reply', SELF).to.map((a) => a.address)).toEqual([
      'bob@etu.emse.fr',
    ]);
    const toAlias = original({ to: [{ address: 'me@emse.fr', name: null }], cc: [] });
    const all = replyMessage(toAlias, 'reply_all', SELF);
    expect([...all.to, ...all.cc].map((a) => a.address)).toEqual(['prof@emse.fr']);
  });

  it('every message carries its own send id (suid, M6)', () => {
    const a = replyMessage(original(), 'reply', SELF);
    const b = replyMessage(original(), 'reply', SELF);
    expect(a.suid).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.suid).not.toBe(b.suid);
    expect(emptyMessage().suid).not.toBe(emptyMessage().suid);
  });
});

describe('forwardMessage', () => {
  it('no recipient, the header block, the body, and every part carried by reference', () => {
    setLocale('en', { reload: false });
    const forward = forwardMessage(
      original({
        attachments: [
          ...original().attachments,
          {
            messageId: '40',
            part: '3',
            filename: 'logo.png',
            contentType: 'image/png',
            size: 1,
            contentId: 'logo@x',
            inline: true,
          },
        ],
      })
    );
    expect(forward.to).toEqual([]);
    expect(forward.subject).toBe('Fwd: Exam');
    expect(forwardMessage(original({ subject: 'TR: Exam' })).subject).toBe('TR: Exam');
    expect(forward.text).toContain(
      '---------- Forwarded message ----------\nFrom: Prof <prof@emse.fr>'
    );
    expect(forward.text).toContain('Subject: Exam\nTo: Me <me@etu.emse.fr>, bob@etu.emse.fr');
    expect(forward.text.endsWith('line 1\n> earlier')).toBe(true);
    expect(forward.forwardedParts).toEqual([
      { messageId: '40', part: '2' },
      { messageId: '40', part: '3' },
    ]);
    expect(forward.origin).toEqual({
      kind: 'forward',
      messageId: '40',
      messageIdHeader: '<abc@x>',
    });
  });
});

describe('composeDirty (review of #4211, P2-4)', () => {
  const reply = {
    ...emptyMessage(),
    to: [{ address: 'bde@etu.emse.fr', name: 'BDE' }],
    subject: 'Re: Gala',
    text: '> quote',
  };

  it('the files a reopened draft opened with are not an edit; adding or removing one is', () => {
    const file = (uploadId: string) => ({ uploadId, filename: 'a', contentType: 'x', size: 1 });
    const opened = { ...reply, attachments: [file('kept:2')] };
    expect(composeDirty({ ...opened }, opened)).toBe(false);
    expect(composeDirty({ ...opened, attachments: [] }, opened)).toBe(true);
    expect(composeDirty({ ...opened, attachments: [file('kept:2'), file('u1')] }, opened)).toBe(
      true
    );
    expect(composeDirty({ ...reply, attachments: [file('u1')] }, reply)).toBe(true);
  });

  it('prefilled recipients are not writing: an untouched reply or mailto is clean', () => {
    expect(composeDirty({ ...reply }, reply)).toBe(false);
    // The same addresses, another case: still what it opened with.
    expect(
      composeDirty({ ...reply, to: [{ address: 'BDE@etu.emse.fr', name: null }] }, reply)
    ).toBe(false);
  });

  it('a recipient added or removed, a subject, a body or a file the reader changed is dirty', () => {
    expect(
      composeDirty({ ...reply, to: [...reply.to, { address: 'a@emse.fr', name: null }] }, reply)
    ).toBe(true);
    expect(composeDirty({ ...reply, to: [] }, reply)).toBe(true);
    expect(composeDirty({ ...reply, cc: [{ address: 'a@emse.fr', name: null }] }, reply)).toBe(
      true
    );
    expect(composeDirty({ ...reply, subject: 'Re: Gala (2)' }, reply)).toBe(true);
    expect(composeDirty({ ...reply, text: 'Merci, à samedi' }, reply)).toBe(true);
    const blank = emptyMessage();
    expect(composeDirty({ ...blank }, blank)).toBe(false);
  });
});

describe('helpers', () => {
  it('formatAddress, escapeHtml, quoteLines, htmlToText', () => {
    expect(formatAddress({ address: 'a@b', name: null })).toBe('a@b');
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'
    );
    expect(quoteLines('a\r\n>b')).toBe('> a\n>>b');
    expect(htmlToText('a<br>b&#233;&#x41;&unknown;')).toBe('a\nbéA&unknown;');
    expect(emptyMessage()).toMatchObject({ to: [], html: null, origin: null, draftId: null });
  });

  it('htmlToText reads the text from a parsed document: no tag survives, nested or not (CodeQL js/incomplete-multi-character-sanitization)', () => {
    expect(htmlToText('<p>Bonjour</p><div>le <b>gala</b></div>')).toBe('Bonjour\nle gala');
    expect(htmlToText('<style>p{color:red}</style><script>alert(1)</script>texte')).toBe('texte');
    // A tag split around another one: a pattern that strips `<script>` once leaves one behind.
    const nested = htmlToText('<scr<script>x</script>ipt>alert(1)</scr</script>ipt>fin');
    expect(nested).not.toMatch(/<script/i);
    expect(htmlToText('a &lt;script&gt; b')).toBe('a <script> b');
  });
});

describe('mailtoMessage (second review, M-6)', () => {
  const to = (address: string) => ({ address, name: null });

  it('prefills a new message from the addresses, to, cc, bcc, subject and body', () => {
    const message = mailtoMessage(
      'mailto:bde@example.test,%20info@example.test?CC=tresor@example.test&bcc=x@example.test' +
        '&Subject=Gala%20d%27hiver&body=Bonjour%2C%0D%0A2+places%20svp'
    );
    expect(message).toMatchObject({
      to: [to('bde@example.test'), to('info@example.test')],
      cc: [to('tresor@example.test')],
      bcc: [to('x@example.test')],
      subject: "Gala d'hiver",
      // RFC 6068: `+` is a plus, not a space; CRLF becomes a line break.
      text: 'Bonjour,\n2+places svp',
      html: null,
      origin: null,
    });
  });

  it('ignores every other header, and keeps only plain addresses', () => {
    const message = mailtoMessage(
      'mailto:a@b.test?from=boss@example.test&reply-to=evil@example.test&attach=/etc/passwd' +
        '&to=%22Evil%22%20%3Cx%40y%3E,ok@example.test,not-an-address'
    );
    expect(message?.to).toEqual([to('a@b.test'), to('ok@example.test')]);
    expect(message).not.toHaveProperty('from');
    expect(message?.attachments).toEqual([]);
  });

  it('drops malformed percent-encoding, folds the subject onto one line, strips control characters', () => {
    const message = mailtoMessage('mailto:a@b.test?subject=a%0Ab%07c&body=%E0%A4%A&to=%ZZ');
    expect(message?.subject).toBe('a bc');
    expect(message?.text).toBe('');
    expect(message?.to).toEqual([to('a@b.test')]);
  });

  it('answers null for anything that is not a mailto link', () => {
    expect(mailtoMessage('https://example.test')).toBeNull();
    expect(mailtoMessage('MAILTO:a@b.test')?.to).toEqual([to('a@b.test')]);
  });
});

describe('the quote apart from the field', () => {
  it('split then join gives back exactly what replyMessage and forwardMessage built', () => {
    for (const built of [replyMessage(original(), 'reply', SELF), forwardMessage(original())]) {
      const { body, quote } = splitQuote(built);
      expect(body).toBe('');
      expect(quote.length).toBeGreaterThan(0);
      expect(joinQuote(body, quote)).toBe(built.text);
    }
  });

  it('a message without an origin has no quote (a mailto: body stays in the field)', () => {
    const typed = { ...emptyMessage(), text: '\n\nhello' };
    expect(splitQuote(typed)).toEqual({ body: '\n\nhello', quote: '' });
  });

  it('bodyWithoutQuote strips the quote once, and drops it when the text no longer ends with it', () => {
    expect(bodyWithoutQuote('Hi\n\nQ', 'Q')).toEqual({ body: 'Hi', quote: 'Q' });
    expect(bodyWithoutQuote('Hi\n\nQ edited', 'Q')).toEqual({ body: 'Hi\n\nQ edited', quote: '' });
  });

  it('quoteForDisplay removes the chevrons of a reply and splits a forward at its header', () => {
    expect(quoteForDisplay('On x wrote:\n> a\n>> b\n> ', 'reply')).toEqual({
      head: 'On x wrote:',
      body: 'a\n> b\n',
    });
    expect(quoteForDisplay('H1\nH2\n\n> raw', 'forward')).toEqual({
      head: 'H1\nH2',
      body: '> raw',
    });
  });
});

describe('composeSent: the html half exists only when something asks for it', () => {
  const QUOTE = 'Le 9 décembre, BDE a écrit :\n> Le gala est samedi.\n>> avant';

  it('plain text with no typeface stays text only, quote or not', () => {
    expect(composeSent('Merci', '', undefined, 'default')).toEqual({ text: 'Merci', html: null });
    expect(composeSent('Merci', QUOTE, 'reply', undefined)).toEqual({
      text: `Merci\n\n${QUOTE}`,
      html: null,
    });
  });

  it('markdown keeps its source as the text half and renders the html half', () => {
    const sent = composeSent('so **yes**', '', undefined, 'default');
    expect(sent.text).toBe('so **yes**');
    expect(sent.html).toContain('<strong>yes</strong>');
  });

  it('a reply quote is a Gmail block with the left bar, escaped, chevrons removed', () => {
    const sent = composeSent('**ok** <b>x</b>', `${QUOTE} <i>`, 'reply', 'default');
    expect(sent.html).toContain('<div class="gmail_quote">');
    expect(sent.html).toContain('<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;');
    expect(sent.html).toContain('Le 9 décembre, BDE a écrit :');
    expect(sent.html).toContain('Le gala est samedi.');
    expect(sent.html).toContain('&lt;i&gt;');
    expect(sent.html).not.toContain('<i>');
    expect(sent.html).not.toContain('&lt;b&gt;x&lt;/b&gt;</strong>');
    expect(sent.text).toBe(`**ok** <b>x</b>\n\n${QUOTE} <i>`);
  });

  it('a forward quote has its header and body, and no bar', () => {
    const sent = composeSent(
      '**fyi**',
      '---- Transféré ----\nDe : a\n\nCorps',
      'forward',
      'default'
    );
    expect(sent.html).toContain('Corps');
    expect(sent.html).toContain('De : a');
    expect(sent.html).not.toContain('<blockquote');
  });

  it('a typeface alone builds the html half, on the outer wrapper only', () => {
    const sent = composeSent('plain', QUOTE, 'reply', 'mono');
    expect(sent.html!.startsWith('<div style="font-family:')).toBe(true);
    expect(sent.html!.split('font-family').length - 1).toBe(1);
  });

  describe('hostile input', () => {
    const NL = String.fromCharCode(10);
    const HOSTILE = '<script>alert("x")</script> \' & "q" <img src=x onerror=y>';

    it.each(['reply', 'forward'] as const)('a hostile %s quote is text, never markup', (kind) => {
      const quote =
        kind === 'reply'
          ? ['From: <b>' + HOSTILE, ...HOSTILE.split(' ').map((w) => '> ' + w)].join(NL)
          : ['From: ' + HOSTILE, 'Subject: ' + HOSTILE, 'Date: ' + HOSTILE, '', HOSTILE].join(NL);
      const sent = composeSent('**ok**', quote, kind, 'default');
      const doc = new DOMParser().parseFromString(sent.html!, 'text/html');
      expect(doc.body.querySelectorAll('script,img,svg,iframe,style').length).toBe(0);
      for (const el of Array.from(doc.body.querySelectorAll('*')))
        expect(el.getAttributeNames().filter((n) => n.startsWith('on'))).toEqual([]);
      expect(sent.html).toContain('&lt;script&gt;');
      expect(doc.body.textContent).toContain('alert("x")');
      expect(sent.html).not.toMatch(/<script|<img|onerror=y>/i);
    });

    it('hostile header lines of a reply (sender, subject, date) are escaped one by one', () => {
      const view = ['De : <i>Mallory</i> &amp; "co"', 'Objet : <svg onload=x>', "Date : '1'"].join(
        NL
      );
      const sent = composeSent('**ok**', view + NL + '> body', 'reply', 'default');
      expect(sent.html).toContain('&lt;i&gt;Mallory&lt;/i&gt; &amp;amp; &quot;co&quot;');
      expect(sent.html).toContain('&lt;svg onload=x&gt;');
      expect(sent.html).toContain('&#39;1&#39;');
      expect(sent.html).not.toMatch(/<i>|<svg/);
    });

    it('markdown typed in a quote stays literal, and the text half keeps its chevrons', () => {
      const quote = 'Le 9, BDE a écrit :' + NL + '> **bold** # h';
      const sent = composeSent('**ok**', quote, 'reply', 'default');
      const quoted = sent.html!.slice(sent.html!.indexOf('<blockquote'));
      expect(quoted).toContain('**bold** # h');
      expect(quoted).not.toMatch(/<strong>|<h1/);
      expect(sent.text).toContain(NL + '> **bold** # h');
    });

    it('an empty body with a typeface and a quote still sends the quote, in an empty line', () => {
      const sent = composeSent('  ', 'Le 9, BDE a écrit :' + NL + '> hi', 'reply', 'serif');
      expect(sent.html).toContain('<div><br></div>');
      expect(sent.html).toContain('hi');
      expect(sent.html!.startsWith('<div style="font-family:Georgia')).toBe(true);
    });
  });
});

describe('a draft reopened in the composer', () => {
  async function draft(overrides: Partial<MailMessage> = {}): Promise<MailMessage> {
    return { ...original(), id: '77', folderId: '6', ...overrides };
  }

  it('carries the recipients, the subject, the text and the draft itself', async () => {
    const { draftMessage } = await import('./mailCompose');
    const opened = draftMessage(
      await draft({
        bcc: [{ address: 'hidden@etu.emse.fr', name: null }],
        text: 'Bonjour',
        subject: 'PO10342356',
      })
    );
    expect(opened).toMatchObject({
      to: [{ address: ME }, { address: 'bob@etu.emse.fr' }],
      bcc: [{ address: 'hidden@etu.emse.fr' }],
      subject: 'PO10342356',
      text: 'Bonjour',
      draftId: '77',
      origin: null,
      html: null,
    });
  });

  it('carries none of the draft files by part id: the composer downloads them into chips', async () => {
    const { draftMessage } = await import('./mailCompose');
    const opened = draftMessage(await draft());
    expect(opened.attachments).toEqual([]);
    expect(opened.forwardedParts).toEqual([]);
  });

  it('reads an html-only draft as text and recovers the font and what it answers', async () => {
    const { draftMessage } = await import('./mailCompose');
    const opened = draftMessage(
      await draft({
        text: null,
        html: '<div style="font-family:Georgia, \'Times New Roman\', serif"><div>Salut<br>toi</div></div>',
        inReplyTo: '<orig@x>',
        draftOrigin: { kind: 'reply', messageId: '12' },
      })
    );
    expect(opened.text).toBe('Salut\ntoi');
    expect(opened.font).toBe('serif');
    expect(opened.origin).toEqual({ kind: 'reply', messageId: '12', messageIdHeader: '<orig@x>' });
  });
});
