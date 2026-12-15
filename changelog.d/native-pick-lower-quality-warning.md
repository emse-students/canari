### Fixed - a long video picked natively now warns once that it will be sent at a lower resolution

The iOS/Android picker encoded a long video at pick time without the lower-quality toast the web pick shows, and the conversation composer vetted no pick at all; every pick now goes through `warnLowerQuality` and the duration check, once per pick. See [video-preparation](docs/wiki/frontend/video-preparation.md).
