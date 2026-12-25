### Changed - forms and long dialogs are full-screen pages on a phone

The shared `Modal` has a `variant="form"`: below the `sm` breakpoint it is an edge-to-edge page (safe areas, back arrow and title header, footer above the keyboard), and the centred dialog from `sm` up. The event deposit sheet and the other form or long-content modals use it; short confirmations stay dialogs ([durable-rules](docs/wiki/durable-rules-ui-components-and-text.md)).
