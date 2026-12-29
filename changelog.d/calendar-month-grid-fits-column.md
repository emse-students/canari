### Fixed - Calendar: the month grid fits its column at 1280px

The month grid had a pixel floor of seven cells and scrolled sideways under it, so at 1280px in the desktop layout the Sunday column was cut off and a scrollbar showed. It now takes the width it is given (seven `minmax(0, 1fr)` columns, content clipped), in light and dark alike ([calendar](docs/wiki/frontend/modules/calendar.md)).
