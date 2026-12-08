## P2 - Native "Nouvelle discussion" opens in a real sheet, with a handle and swipe-down to close

target: 1.10.0

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)). On the native apps "Nouvelle
discussion" opens as a full page that cannot be dismissed like the other sheets. It must open in the
same sheet as the other bottom sheets (a handle, a swipe down to close, the overlay history entry so
the system back closes it first, [section-navigation](../frontend/section-navigation.md) lists the
overlay rule). Reuse the existing sheet component, do not draw a second; read it on the Mi 9T and the
iPhone, with the keyboard open. A test asserts the sheet closes on the handle gesture and on the
system back.
