## Reading owed - the swipe that closes the keyboard, and the capital after a new line

target: 1.12.3

Built in `feat/keyboard-swipe-dismiss` ([section 8](../frontend/keyboard-and-send-motion.md#8-a-downward-drag-closes-the-keyboard-2026-12-23)). To read on the Mi 9T and the iPhone 12: (1) keyboard up in a DM, drag the thread down: the keyboard closes on release and the history scrolls; (2) a tap, a scroll started at rest, a sideways reply swipe and a text selection never close it; (3) type "bonjour", Enter: does the keyboard show capitals after the new line (Gboard and iOS)? If not, the hand-made `<br>` plus the invisible filler (`COMPOSER_EMPTY_LINE_FILLER`) is the suspect (section 8, "The capital after a new line"): the next step is a trailing-`<br>` anchor in `MentionComposerInput`. *Size: a reading.*
