### Fixed - the home "Discussions" card shows a salon's last message instead of "Open to read the messages"

The row reads the copy of the salon's last page this device keeps, with no history request and no open, and draws a stored row only while the server proves it is the salon's current last message (`lastId` of the unread counts): a deleted or edited message is never a preview (the proof is withdrawn by a live delete or edit and by a lost stream). See [the card](docs/wiki/frontend/modules/chat.md#the-home-discussions-card-lists-recent-salons-beside-the-conversations-2026-12-05).
