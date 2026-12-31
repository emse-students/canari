### Fixed - the directory's promo menu no longer offers years that have not started

A promo is the year of entry, so the menu stopped at 2030 for nothing: it now ends at the current year, through the same helper as the pricing picker (`lastPromoYear`), which also sets the year a new cursus entry starts at.
