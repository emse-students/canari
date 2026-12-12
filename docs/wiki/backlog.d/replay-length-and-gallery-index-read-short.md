## P3 - a replay's card length is short by about 6 s and a saved replay is indexed at about 2 s by the Gallery
target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

Found in sitting S11 (2026-11-19), split from the replay-stall entry.

- **The card's length is short by about 6 s.** `durationMs` is taken from the FIRST segment's arrival to the
  last, and the first three segments arrive in one burst after the recorder's start-up, so the media they hold
  is not counted: 64.6 s on the card against 70.7 s of media on the Mi, 77.2 s against 82.7 s for the
  flip-and-pause live. The progress line's total jumps during play. Derive it from the media (`atMs` of the last
  segment plus its length), not from arrival times.
- **A saved replay is indexed by MediaStore at about 2 s.** The Gallery plays the whole fragmented MP4 but the
  listed length and the seek bar are wrong. Write a moov duration, or remux the saved part, so the gallery's
  index agrees with the file.
