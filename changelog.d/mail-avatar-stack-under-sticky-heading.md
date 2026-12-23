### Fixed - a mail thread with several people no longer draws its faces over the sticky day heading

The stacked faces of a multi-participant thread carried a `z-10` that escaped into the list and beat the sticky day heading (also `z-10`, earlier in the DOM). The stack now isolates its own stacking context, so its layers stay inside it.
