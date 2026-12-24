## P3 - the universal search's association rows carry no reach, so homonyms there have no label

target: 1.12.4

The shared label ([association-homonyms](../association-homonyms.md)) is wired on the pickers, the republish dialog and the
tiles, whose reads now serve `reach`. The universal search's association rows come from a separate endpoint that does
not, so two homonyms there are not told apart. Serve the same narrow `reach` (campus and formation only) on that endpoint
and call `disambiguationLabels` in `UniversalSearch.svelte` over the rows shown.
