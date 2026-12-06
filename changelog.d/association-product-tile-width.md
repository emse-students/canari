### Fixed - the shop tiles of an association are wider

The "Recharge du compte" tile no longer wraps its title one word per line beside the members-only badge, and its amount chips sit on one row: the shop wall has its own wider grid (`SHOP_CARD_GRID`, 24rem minimum), and the badge wraps below the title when space is short. See [cardGrid.ts](frontend/src/lib/components/layout/cardGrid.ts).
