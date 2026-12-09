### Fixed - Android : les notifications jouent de nouveau les gazouillis de Canari au lieu du son par défaut

Les canaux de notification stockaient leur son par un numéro de ressource qu'une version suivante a décalé ; les messages, mentions, réactions et la sonnerie d'appel jouaient donc le son par défaut. Les canaux passent en `_v3` et nomment le fichier (le mail reçoit le gazouillis des messages) ; ce que l'utilisateur avait réglé est repris ([sounds](docs/wiki/frontend/sounds.md#a-channel-sound-is-stored-by-name-never-by-numeric-id-2026-12-09)).
