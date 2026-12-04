### Fixed - a call answered on the ring proves its group current by the server's epoch again

The group status read dropped the server's `activeEpoch`, so every answer fell back to "the server sends no epoch"; both group readers now share one mapping, and the two states that would have been misjudged once it went live (an external join of ours in flight, a server epoch read before the frames moved) are read as such ([calls](docs/wiki/frontend/modules/calls.md#the-status-read-carries-the-servers-epoch-187-2026-12-04)).
