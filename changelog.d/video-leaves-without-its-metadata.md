### Security - a sent video no longer carries where, on what and when it was filmed

The re-encode copied the source's tags, an Android camera's GPS atom included, into the uploaded file; the muxer now writes none and the output is read back and refused if any is left ([video-preparation](docs/wiki/frontend/video-preparation.md#the-video-leaves-without-its-metadata-2026-12-01-charter-principle-1)).
