### Fixed - the cross-client rig's KILL-2, GRP-8 and HEAL-REVOKE rows run again, and their readings are on the campaign page

The KILL-2 row waited 23 days for a cookie commit (the rig believed the refresh cookie lives 7 days, the server sets 30), and GRP-8 and HEAL-REVOKE-5 died minting a group with no members. KILL-2 and G-QUOTA read PASS on dev, HEAL-REVOKE-5 found a fresh device that still reconciles ([campaign](docs/wiki/cross-client-campaign-1-4-1.md#7-readings-taken-on-dev-after-the-campaign-1123-alpha2-2026-12-23)).
