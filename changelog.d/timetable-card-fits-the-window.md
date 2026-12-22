### Fixed - the Calendrier lesson card stays inside the window

A lesson low on the screen pushed its card (note, description) under the window edge, out of reach: the card is now placed from its measured height, lifted to end inside the window, and scrolls inside when taller than it (`frontend/src/lib/timetable/hoverCardPlacement.ts`). The personal-slot form drops its "rien que pour toi" sentence (owner, 2026-12-22).
