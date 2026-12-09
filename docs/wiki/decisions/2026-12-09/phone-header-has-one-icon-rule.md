# The phone header has one icon rule

Owner, 2026-12-09. (owner, 2026-12-09): every tab shows the same global set,
the bell, the launcher grid and the avatar; tab actions live in the tab's own row ("+" and the
search of Mail, Discussions). The home feed has no row, so it adds "+" and the magnifier to the
header (another PR removes the Fil search row). The set is ONE function,
`phoneHeaderControls(pathname)`, rendered by `MobileHeader`; no page adds markup to it.
