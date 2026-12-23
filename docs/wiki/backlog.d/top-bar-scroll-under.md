## P3 - the phone top bar glass: let content scroll under it

target: 1.12.4

The top bar is one glass surface ([section-backdrops](../frontend/section-backdrops.md#the-top-bar-one-surface-glass-or-solid))
but stays in the layout flow, so only the backdrop is blurred behind it. To blur scrolled content, overlay the header,
pad `.page-scroll-wrap` by its height, give the ~16 `sticky top-0` sites a matching `top`, and pad the chat shell.
Decide after the bench readings: if Android flips to solid there is nothing to blur and this entry is deleted.
