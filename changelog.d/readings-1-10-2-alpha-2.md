### Changed - the Mi 9T readings of 1.10.2-alpha.2: a new group's name reaches a closed phone (PASS), Custom Tab provider pin (FAIL)

A group created while the phone's app is killed is titled by its name on the join banner and the next message. The Custom Tab provider pin still opens the identity-provider page in the default browser: `providers=[]` because Chrome resolves no https VIEW on that phone ([record](docs/wiki/device-verification.md#the-mi-9t-readings-of-2026-12-13-1102-alpha2-a-new-groups-name-reaches-a-closed-phone-the-custom-tab-provider)).
