# The mail font: Canari by default, and a mail's own font wins (owner, 2026-12-16)

**Owner, 2026-12-16:** *"Quand je choisis la police de mon mail, je veux qu'elle change graphiquement."*;
*"par défaut, on peut mettre la police Canari finalement"*; *"Les mails dans le reste de l'interface
(boîte de réception, aperçu etc) doivent pouvoir s'afficher avec la police Canari par défaut aussi."*

**The reading-view rule was put to the owner through AskUserQuestion and confirmed by him
(2026-12-16):** a mail that declares its own font keeps it; the Canari font applies only when the mail
sets none.

## What follows

- **Root cause of "the font does not change":** the choice set `font-family` on the rendered preview
  only; the writing `<textarea>` never received it. It now carries the choice for every font.
- **Default:** the composer opens on `canari`. `default` stays, relabelled "System"/"Systeme": it
  sends no font, the recipient's client draws its own (the editing surface shows `system-ui`).
- **Sent HTML:** only a font stack, never a file (`canari` falls back to Segoe UI, Inter, Arial). An
  UNTOUCHED default sends no font, so a plain mail stays plain text; a choice the reader made is sent.
- **Reading:** list rows, previews and plain text inherit the app's Nunito already. The sandboxed
  HTML frame (opaque origin, no `app.css`) gets Nunito latin as a `data:` URL inside its srcdoc, which
  `font-src data:` already allows: no remote fetch, sandbox and policy unchanged.

Charter: principle 3 (attention) and 5 (kindness) are untouched; nothing remote is loaded (principle 1).
