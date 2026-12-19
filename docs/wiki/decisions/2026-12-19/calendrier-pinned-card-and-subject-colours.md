# Calendrier: a click pins the card, lessons carry more lines, a colour per subject, a lighter header

Owner, 2026-12-19, desktop web and phone. Charter principle 7 (simplicity), [principes](../../../principes.md).

1. **The hover card sat far from the pointer** (a bug). The card is `fixed` and placed in viewport
   coordinates, but the section backdrop above it is a containing block (`backdrop-filter`,
   `will-change: transform`), so it was offset by the ancestor's own position. It is portalled to the
   body (`use:portal`). A second guard in `actions/fixedPopover.test.ts` now fails any component that
   places a `fixed` element with `style:left/top` from a `getBoundingClientRect` without `use:portal` on
   that element (the first guard only knew `bindFixedPopover`).
2. **"Le clic fige la carte".** On a desktop a click on a lesson no longer opens the right-side panel
   (it repeated the hover card and squeezed the grid, cutting off the "Liste" tab and the "next"
   arrow). It PINS the hover card beside the lesson: same placement, but it takes the pointer (text can
   be selected and copied), carries the description, is a non-modal `role="dialog"` named by the lesson
   and takes the focus. It stays until a press elsewhere, Escape (focus goes back to the lesson), or a
   click on another lesson (the pin moves); changing the view or the day shown also lets it go. A lesson
   is a native button, so Enter and Space pin it. On a phone nothing changes: the bottom sheet. The
   desktop side-sheet code path is deleted.
3. **"La retirer partout".** The sentence "Ces informations viennent de ton lien, Canari les lit a
   l'ouverture et ne les garde pas." (`timetable_source_note`) is removed from every lesson detail, with
   its key. The fact stays stated on the Calendrier settings page (`timetable_privacy`: "Aucun cours
   n'est conserve sur le serveur") and in the privacy policy; nothing was added elsewhere.
4. **More lines in a block.** The title wraps over as many lines as the block's height allows, then the
   time and room line, then the teacher if a line is left; a short block keeps its single title line
   (`timetable/blockLayout.ts`, from the height in rem and the reader's type scale).
5. **A colour per subject, automatic** ("Automatiques, modifiables"; the editing half is a later
   change). `timetable/subjectColor.ts`: the key is the title without its session kind ("Cours", "TD",
   "TP", "Examen ecrit", "Conference", "Tutorat de", case and accent insensitive) and without what
   follows a " - " (teacher, group); an FNV-1a hash picks one of eight `--color-subject-1..8` tokens
   (`app.css`, light and dark). **The block is tinted by the subject and keeps the link's colour as its
   left edge.** An `overrides` record (key to slot) is consulted before the hash: the later "modifiables"
   plugs in there.
6. **The header.** The page's links and settings are two icon buttons in the title row, on a phone too
   (`PageHeader` `inlineActions`: the stacking under the title exists for wide labelled buttons).
   "Mes liens" became an icon beside the gear, the app's existing header-action pattern, rather than a
   menu. The date and the previous / today / next group share one row, nothing below it.

Review round: the card FOLLOWS a scroll or resize (it never closes on them); Escape returns the focus without a tooltip replacing the card; a pin moves the focus to the card; a pinned lesson that leaves the grid (a link hidden) closes it. A block's hover is an outline, the tint stays at 18 % so the muted text keeps 4.5:1 on every slot (measured from `app.css` by `subjectColor.test.ts`). The type scale is followed through a `MutationObserver` on the root's style.
