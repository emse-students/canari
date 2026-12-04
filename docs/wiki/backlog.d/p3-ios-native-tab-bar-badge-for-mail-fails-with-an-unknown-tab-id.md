## P3 - the iPhone logs `[NativeTabBar] badge failed: unknown tab id: mail` at every start

target: 1.9.0

Met in the in-app log of the iPhone 12 on `1.8.7-alpha.3` while reading the call answer: `W [NativeTabBar] badge
failed: unknown tab id: mail`, 16 times in the retained log, one per cold start (at the start of the
session, a few hundred ms after the page loads). The native tab bar carries 4 tabs at first and 5 after
the page's second `TabBarOverlay apply` (syslog `tabs=4` then `tabs=5`), so the page seems to set the mail badge
while the bar does not yet hold a `mail` tab. It is the visible end of an ordering between the page's
badge write and the bar's tab list, and it is a warning nobody reads; either the badge is applied after the
tab exists or it is not asked for at all. Not filed anywhere else (no wiki page mentions the line).
