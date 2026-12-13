### Fixed - the photo fan of one send draws a picture on each visible card, and a pair turns less

The cards behind the front photo were empty grey rectangles by design; they now show their own thumbnail (at most three, fetched only once the front card has loaded), and the half-opening follows the count: 6 degrees for two photos, 10 for three, 14 from four ([stack](docs/wiki/frontend/modules/media-batch-stack.md#the-photo-fan-a-stack-with-no-caption)).
