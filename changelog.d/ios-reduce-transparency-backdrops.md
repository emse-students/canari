### Fixed - an iPhone with Reduce Transparency on no longer draws the section backdrops

The iOS shell now tells the page its Reduce Transparency option, which WebKit does not expose, and the backdrop and its translucent cards go away; `prefers-reduced-transparency` is honoured where the engine has it ([section-backdrops](docs/wiki/frontend/section-backdrops.md#reduce-transparency-on-ios)).
