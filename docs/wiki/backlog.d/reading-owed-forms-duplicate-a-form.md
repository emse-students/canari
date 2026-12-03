## P2 - Reading owed - duplicating a form (G-DUP) on dev

target: 1.8.6

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

Built (owner, 2026-11-30): "Dupliquer" in a form row's "..." menu, `POST /forms/:id/duplicate`
([forms](../frontend/modules/forms.md#duplicating-a-form-g-dup-owner-2026-11-30)).

**The reading that closes it, on a pre-release served on dev, as a manager**: duplicate a form that has
answers, a paid grid or price, an answer condition between two questions and a question with an image. The
copy opens in its editor as a draft titled "... (copie)", holds the same questions and prices, has NO
answer, no opening or closing date and no banner, the condition still points at the copy's own question, the
image shows and can be replaced and saved on the copy (a second edit must not be refused), and the original
is unchanged. Then duplicate as an account that may not edit the form (it is refused).
