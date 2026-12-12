# The desktop rail is the phone's places plus Notifications and Agenda, and "Tableau de bord" becomes "Menu"

Owner, 2026-12-09. Charter: principle 7 (simplicity) - one set of places on every device.

Rail order: Feed, Communities, Chats, Mail (gated as today), Notifications, Agenda, Menu; Settings
stays pinned at the bottom. Forms, Bookings and Shop leave the rail and live in the Menu (the Menu is
lit while one of them is open). It is expressed by a `desktopNav` flag in the one places registry.
The label is "Menu" in French and English everywhere user-visible; the route stays `/dashboard`.

Mechanism: [section-navigation](../../frontend/section-navigation.md#the-menu-and-the-desktop-rail-owner-2026-12-09).
