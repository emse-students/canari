### Fixed - a seek ahead in a streamed video reads the target's fragment instead of every segment before it

The stream reads the file's own index once and jumps to the fragment holding the target; the part
skipped is fetched only if the reader seeks back into it or saves the video
([video-player](docs/wiki/frontend/modules/video-player.md#a-seek-ahead-of-the-download-reads-its-own-fragment-2026-12-17)).
