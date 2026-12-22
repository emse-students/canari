### Changed - voice notes are recorded at a speech bitrate

A voice note was recorded at the engine's default of 128 kb/s mono, four times what speech needs: a one-minute note weighed about 960 KB. The recorder now asks 48 kb/s (about 360 KB), same codec and container. Photos were measured too and stay as they are ([measurements and decision](docs/wiki/decisions/2026-12-22/image-and-voice-encode-quality.md)).
