## Product grids: the shared size columns, built - what is still owed is a reading on dev

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

Built (owner, 2026-11-21: "shared size columns for product grids", launch now): a form's priced
grids may name a SHARED COLUMN SET, so the sizes of a shop are typed once and every grid that uses
them follows ([forms](../frontend/modules/forms.md#product-grids-may-share-their-columns-owner-2026-11-21)).
No migration, no data rewrite.

**Owed on dev, as a manager and as a buyer**, once the pre-release carrying it is up: on a form with
three product grids typed with the same sizes, share the columns of the first (the editor offers to
attach the other two), rename a size and add one from any of the three, and see all three change;
remove a size that an answer ordered and read the warning; submit one order across two of the grids
and read the manager's list, the "Articles" and "Totaux" sheets of the export. An older app (`1.7.x`)
must draw the same grids and take the same order.

**Read on dev, `1.8.4-alpha.6`, web (2026-11-30, desktop browser, a manager and a buyer account, an association form with three priced grids): PARTIAL, most of it PASSES.** Sharing was already in place on the form (one set "Tailles", 3 grids). In the editor: a size renamed from the second grid and a size added from the third both appeared in the first and second (`XS, SS, M, XXL, XXXL` everywhere), and the published form carried them in all three grids. On a form whose answer ordered XS, removing XS raised the inline confirmation "Des reponses contiennent cet article. Les commandes passees gardent leur libelle et leur prix, mais il ne sera plus propose. Le supprimer ?" (cancelled, nothing changed). As a buyer, the three grids showed the same five sizes; one order across Pull and Tee (3 pieces) was accepted, and kept the size's id across its rename. The manager's list, the "Totaux" tab (per grid, 1 / 2 / 0 pieces, 3 in all), the Excel export (sheets `<form>`, `Articles`, `Totaux`) and the two CSV exports agreed. **Left:** the editor OFFERING to attach the other two grids at the moment the first is shared (the form was already shared, and unsharing then sharing again offered nothing visible), and an older `1.7.x` app drawing the same grids and taking the same order.
