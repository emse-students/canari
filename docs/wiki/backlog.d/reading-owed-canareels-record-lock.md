## Reading owed - CanaReels: slide to the padlock locks a take, one tap on stop ends it

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Built 2026-11-27 (`feat/canareels-record-lock`, owner decision of the day): while a take is held, a
padlock appears left of the shutter; lifting the finger over it keeps recording hands-free and the
shutter shows stop ([reels](../frontend/modules/reels.md#slide-to-lock-owner-2026-11-27)). The reducer, the
rectangle test and the shutter's gesture are pinned by unit and component tests; happy-dom draws no
frame and has no thumb.

The reading, on the Mi 9T and the iPhone 12, on the first alpha carrying it, in a CanaReels take:
(1) hold the shutter 3 s and lift: the take ends as before; (2) hold, slide the thumb left onto the
padlock (it lights up), lift: recording continues, the button shows stop, the timer keeps counting;
tap stop: the take ends and goes to the review; (3) hold, slide onto the padlock, slide back off, lift:
the take ends (not locked); (4) a short tap still takes a photo. **Passes when** all four hold, the
page never scrolls or selects during the slide, and the padlock clears the floating tab bar and the
notch on both phones.

**Read on the iPhone 12, `1.8.4-alpha.6` (build 100800406, 2026-11-30): the iPhone half PASSES.** In the composer's camera on dev (a ceiling and furniture, nothing kept or published): (1) held about 5 s and lifted: the take ended into the review; (2) held, slid left onto the padlock (it shows at about 109 x 747 pt, left of the shutter, with the 0:02 timer above), lifted: recording went on (0:09 a few seconds later), the shutter showed stop, a tap on stop opened the review; (3) held, slid onto the padlock and back off, lifted: the take ended into the review (not locked); (4) a short tap took a photo. The padlock is on the bottom row, far from the notch, and the camera view has no tab bar to clear; the page did not scroll or select during the slides. **Left:** the Mi 9T half.

**2026-11-30, `1.8.4-alpha.6`, Mi 9T ([sitting](../device-verification.md#the-readings-of-2026-11-30-184-alpha6-the-mi-9t-and-the-iphone-12-the-arrow-the-catch-up-writes-an-open-at-the-end)): all four items PASS on the Mi 9T.** In the composer's "Ouvrir la camera" take (the post camera, a ceiling filmed): a 3 s hold and lift ended the take and went to the review; a hold slid onto the padlock (it lit up, left of the shutter) and lifted kept recording with the button showing stop and the timer counting on (0:22, 0:29), and a tap on stop went to the review; a hold slid onto the padlock and back off, then lifted, ended the take (not locked); a short tap gave a photo review ("Ajouter" instead of "Suivant"). The gestures were driven with `input motionevent`, so the page-never-scrolls check is by the frames only. **Still owed:** the iPhone 12, and the padlock against the notch on a phone that has one.
