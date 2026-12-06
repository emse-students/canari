### Changed - scrolling back through a conversation loads what is on screen first

Media downloads now go through one scheduler: rows on screen first, then the nearest, photos before video bodies, one video body at a time, and a row scrolled far away stops asking. A video over 6 MB waits for a tap unless the device already holds it ([media-service](docs/wiki/services/media-service.md#loading-order-what-the-gate-decides-when-a-conversation-scrolls-2026-12-06)).
