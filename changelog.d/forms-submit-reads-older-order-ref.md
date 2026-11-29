### Fixed - a new answer reads every older unnamed payment of the member first

A fresh submit now reads all of the member's older answers that may hold an unnamed Lydia request (recording a paid one, refusing while one is unverifiable, dropping a dead one), so a lost callback can no longer double-charge; a previous payment that stays unverifiable past its hold is worded as such, with the organisers as the way out. Multi-answer forms and guests are not covered by this read, only by the confirm callback ([forms](docs/wiki/frontend/modules/forms.md)).
