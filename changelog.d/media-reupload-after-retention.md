### Added - a media the server's window took is put back from a device that still holds it

When the retention deletes a media a member's device still holds, the device now re-uploads the same ciphertext under the same id at its next cache-hit report, and the original message shows it again; a media deleted on purpose (by hand, taken back, moderated) is never restored ([re-upload](docs/wiki/services/media-retention.md#re-upload-after-a-retention-purge)).
