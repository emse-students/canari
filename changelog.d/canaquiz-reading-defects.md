### Fixed - CanaQuiz: standing gap, podium headline, mid-game removal, member resync and the host's live answer counter

The standing line no longer subtracts the gap twice, the last player is no longer told they are on the podium (the server says `onPodium`), the host can remove a player mid-game, a member's screen refetches when its socket reopens, and the host's answer counter moves while players answer ([wiki](docs/wiki/frontend/modules/canaquiz.md#results-and-the-30-day-sweep-slice-4-second-half)).
