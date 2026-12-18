### Changed - public images are served and asked for under their real file name

Logos, group images and card icons are now requested as `/api/media/public/<id>.webp`, which the host in
front of Canari treats as a static file instead of a distinct dynamic address; the old address keeps working
([decision](docs/wiki/decisions/2026-12-18/public-images-carry-their-true-name.md)).
