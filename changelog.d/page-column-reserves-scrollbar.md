### Fixed - no page moves by the scrollbar's width any more

On a desktop with a classic scrollbar, Réglages and the Agenda shifted every line by a few pixels when the page grew past the window: every page drawn in the shared page column now reserves the scrollbar's width up front (`PageContainer`, `app.css`), as Notifications alone did.
