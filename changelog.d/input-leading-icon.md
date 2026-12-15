### Fixed - the share sheet's search field shows its magnifier again

`ui/Input` now draws a `leading` icon and a `trailing` control inside its own wrapper, so an absolute sibling no longer hides behind the field; four call sites converted and a guard forbids the old shape. The icon centres moved 1-2 px and the text start 4 px, a deliberate unification ([controls](docs/wiki/frontend/controls.md)).
