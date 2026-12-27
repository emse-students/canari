### Fixed - the photos and files picked in the new-post composer survive a killed app, and the two owed event guards share one comparison

The media picked before "Publier" are now copied to the device and come back with the text draft after a kill or a reload (up to 100 MiB, erased at sign-out); the owed event edit and delete compare the stored event to their base through one module ([offline](docs/wiki/offline.md)).
