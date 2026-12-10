# A profile previews its publications, the rest is one tap away

Owner, 2026-12-09 (principle 7, simplicity; owner: *"Avec un défilement infini, on ne peut pas
accéder à ce qui est en dessous. On pourrait avoir les 2-3 premiers max, et 'voir plus'"*).
A person's profile (own included) draws the newest THREE and, only when more exist (the read asks
for four to know, no count), a "Voir toutes les publications" button to `/profile/<id>/posts`,
where the list pages with an infinite scroll (an IntersectionObserver sentinel, the existing
cursor, ten a page) and the header's back link returns to the profile. Absent when nothing is
visible and gated by `feedPostsOfferedTo` as before. An association's page keeps its "Voir plus"
button. See [posts](../../frontend/modules/posts.md).
