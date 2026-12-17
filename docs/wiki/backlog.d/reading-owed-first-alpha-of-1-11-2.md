## P2 - Reading owed - what merged after `1.11.1-alpha.5`, on both phones and on dev

target: 1.11.2
reading-bucket: D
reading-when: next-alpha
reading-fixtures: Mi 9T and iPhone 12 on the alpha with the test account, two desktop browsers on dev with two test accounts, one of them holding a BDE role
reading-procedure: take the seven lines below in order; PASS is the result each line states, on every device it names, with no crash and no new warning in the log

The lead takes each line the day the first `1.11.2` alpha is installed, on the bench phones and test accounts.

1. **MLS hand-off gate (#4966), Mi 9T and iPhone:** three leave and return cycles with a message sent from the web while away; each message arrives once and the log holds no `UNGATED` line.
2. **Native residuals (#4974), both phones:** the steps its pull request lists (share sheet senders, refused wake, killed quick reply, shortcut at sign-out, glass pill). The factory wipe is read on the iPhone only: the Mi 9T keeps its data.
3. **Offline owed writes (#4977), Mi 9T:** airplane mode, one write of each kind the pull request names, kill the app, network back: each is applied once.
4. **Audience of a new association and a new list (#4992), dev:** the creation form proposes its BDE's audience, and the BDE can narrow it.
5. **Sealed records (#4967), both phones:** communities and salon names read as before, no undecodable line in the log.
6. **Calendar sheet names (#4995) and nicknames by family name (#4993), dev:** each download names its spaces; the list is sorted by family name.
7. **Concentric corners (#4969), both phones and a desktop browser, light and dark:** panels at 16px, no icon moved.

**Closed when** each line is read PASS, or its defect is an entry of its own.
