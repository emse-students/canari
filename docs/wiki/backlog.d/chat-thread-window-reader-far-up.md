## P3 - the thread's render window only grows while the reader is above the bottom

target: 1.12.7

_2027-01-02: split out of the app speed entry and retargeted from `1.12.6`: it belongs to the windowing chantier (owner)._

The window gives its rows back at the live end ([render window](../frontend/modules/chat-thread-render-window.md#the-render-window)). A reader who stays far up a very long thread still holds every row paginated through (~0.13 MB and 4 listeners per bubble, linear to 1732 bubbles = 251 MB on dev).

Dropping the newest rows is refused by design (the end anchor), so the way is to virtualize the thread: large, and a phone and Safari have to judge the scroll.
