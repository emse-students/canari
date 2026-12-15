### Fixed - a long video picked natively now warns once that it will be sent at a lower resolution

The iOS/Android picker encoded a long video at pick time without the lower-quality toast the web pick shows; both now share `warnLowerQuality`, once per pick. See [video-preparation](docs/wiki/frontend/video-preparation.md).
