# shellcheck shell=bash
#
# The things a COPY of production's database must not carry, and the ones it CANNOT carry, in ONE
# place.
#
# WHY THIS FILE EXISTS. The weekly copy of production into the dev.canari-emse.fr estate, for which
# this list was first written, was DELETED on 2026-10-16 (owner, GDPR review), and the on-demand
# copy into a developer's local stack on 2026-10-24: production data is never copied to a workstation.
# Dev loads a fictional seed through `infrastructure/dev/reset-dev-to-seed.sh`, which reads only the
# media-residue question below.
# The strip list's failure mode is an ABSENCE - a payment column added to an entity next month is a
# live identifier the copy would carry, with nothing to say so - and
# `.github/scripts/tests/local-copy-guards.test.sh` DERIVES the list from the entity declarations
# to catch exactly that.
#
# NO CALLER APPLIES THE STRIPS ANY MORE (the local restore that did was removed 2026-10-24): the dev reset
# reads only the media-residue question below, and `apply_copy_strips` is kept, with its completeness
# test, so a future copy of anything starts from a derived list rather than a remembered one.
#
# Usage of the strips: the caller passes the name of ITS OWN guarded SQL function, which keeps the
# allowlist of writable targets in the script that owns the target.
#   . "$ROOT/infrastructure/lib/copy-strips.sh"
#   apply_copy_strips guarded_sql "$DATABASE" "[caller]"
#
# The ONE question that says whether (d) actually happened, kept in the file that owns (d) so the
# strip and its proof cannot drift apart. The dev reset
# reads it after loading the seed, and an answer other than 0 means rows pointing at objects the
# estate never received.
#
# It counts ROWS that still reference something, not references: the number is only ever compared
# against zero, and a per-column breakdown would be a second list to keep in step with the first.
#
# IT REPORTED 0 OVER THREE ROWS THAT STILL POINTED AT PRODUCTION'S OBJECT STORE, which is the exact
# failure the sentence above says cannot happen. A comment on a post can carry an attachment, and
# `posts.comments` is a jsonb ARRAY OF OBJECTS whose media sits one level down - so neither the
# column list here nor the strip below saw it, and a copy passed its own verification while the feed
# 404ed. Found by `pinrows.mjs --row 11` on 2026-09-05, whose only crime was to navigate W1 to the
# dashboard: `GET /api/media/4a805a13-... -> 404` twice, `[PostMedia] media download failed`, and a
# PASS-DIRTY on a row that had answered its question perfectly.
#
# **A LIST OF COLUMNS IS A CLAIM ABOUT A SCHEMA, AND IT GOES STALE IN SILENCE.** What settles it is
# not reading harder, it is asking the database: a loop over every text and jsonb column looking for
# `mediaId` and `/api/media/`, which is what found this one and answered nothing else on the schema
# of 2026-09-05. It is written out in
# `docs/wiki/infrastructure/databases.md#finding-every-media-reference-a-copy-carries-but-cannot-serve`
# rather than here, and it has to be: `local-copy-guards.test.sh` fails the build if this file so much
# as mentions a container or a client, because the allowlist of writable targets belongs in the
# script that owns the target. Run it against a fresh copy after any schema change that adds a place
# a media reference can hide, and add whatever it names to BOTH the strip and the count.
# shellcheck disable=SC2034
COPY_STRIPS_MEDIA_RESIDUE_SQL="SELECT
    (SELECT count(*) FROM associations WHERE \"logoMediaId\" IS NOT NULL OR \"logoMediaId2\" IS NOT NULL OR \"logoUrl\" IS NOT NULL)
  + (SELECT count(*) FROM association_calendar_events WHERE \"imageMediaId\" IS NOT NULL OR \"imageUrl\" IS NOT NULL)
  + (SELECT count(*) FROM association_products WHERE \"iconMediaId\" IS NOT NULL)
  + (SELECT count(*) FROM partnership_cards WHERE \"iconMediaId\" IS NOT NULL)
  + (SELECT count(*) FROM forms WHERE \"imageMediaId\" IS NOT NULL OR \"imageUrl\" IS NOT NULL)
  + (SELECT count(*) FROM channel_workspaces WHERE \"imageMediaId\" IS NOT NULL)
  + (SELECT count(*) FROM dm_groups WHERE \"imageMediaId\" IS NOT NULL)
  + (SELECT count(*) FROM posts WHERE \"images\" <> '[]'::jsonb)
  + (SELECT count(*) FROM posts p WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(p.\"comments\") c WHERE c ? 'media'))
  + (SELECT count(*) FROM channel_messages WHERE \"attachments\" <> '[]'::jsonb)
  + (SELECT count(*) FROM channel_messages m WHERE to_jsonb(m) ->> 'reelMediaId' IS NOT NULL)
  + (SELECT count(*) FROM association_documents);"

# Applies every strip. $1 = name of the guarded sql function, $2 = database, $3 = log prefix.
apply_copy_strips() {
  local sql="$1" database="$2" prefix="$3"

  # (a) Push tokens belong to production's FCM sender and to real devices. Two independent reasons
  # to remove them: a shared sender would deliver a test notification to a member's phone, and a
  # different sender rejects every one of these rows - which would be 70-odd logged failures per
  # send, and noise is never acceptable. No foreign key references push_token, so TRUNCATE is safe
  # (checked). It matters all the more in a local stack: a local `.env` built by `env-from-prod.sh`
  # carries production's own FIREBASE_SERVICE_ACCOUNT_JSON.
  "$sql" "TRUNCATE TABLE push_token;" "$database"
  printf '%s   push_token truncated\n' "$prefix"

  # (b) EVERY payment-provider column. `associations` carries the Lydia trio
  # `lydiaAccountId`/`lydiaOnboardingComplete` plus `lydiaDashboardUrl`, the last because it is the
  # SAME kind of live identifier - Lydia hands it out once, at business/create, and never re-issues
  # it. The guarded ones below arrived with later migrations.
  #
  # In a local stack the provider keys may be production's LIVE ones (user, 2026-09-02), so a copied
  # identifier is a real connected account or a real payment request that a local mistake could act
  # on. Stripping makes nothing real ADDRESSABLE by accident.
  #
  # `lydiaOnboardingComplete` is a NOT NULL boolean, so it is set false rather than nulled - an
  # association is not onboarded on an account the environment cannot reach.
  "$sql" "UPDATE associations SET \"lydiaAccountId\" = NULL WHERE \"lydiaAccountId\" IS NOT NULL;" "$database"
  "$sql" "UPDATE associations SET \"lydiaOnboardingComplete\" = false WHERE \"lydiaOnboardingComplete\";" "$database"
  "$sql" "UPDATE associations SET \"lydiaDashboardUrl\" = NULL WHERE \"lydiaDashboardUrl\" IS NOT NULL;" "$database"
  "$sql" "UPDATE purchase_records SET \"stripePaymentIntentId\" = NULL WHERE \"stripePaymentIntentId\" IS NOT NULL;" "$database"
  "$sql" "UPDATE submissions SET \"stripeSessionId\" = NULL WHERE \"stripeSessionId\" IS NOT NULL;" "$database"
  # The ENCRYPTED Lydia Business key (migration 100). Ciphertext under production's secret, which
  # neither dev nor a laptop holds (`env-from-prod.sh` regenerates it), so it could not open there -
  # stripped anyway, because "unreadable today" is a property of a secret that may be shared tomorrow.
  # Guarded on the column EXISTING: a dump taken before production ran 100 has none to clear, and
  # an UPDATE naming it would stop the whole copy.
  "$sql" "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'associations' AND column_name = 'lydiaBusinessKeyCiphertext') THEN UPDATE associations SET \"lydiaBusinessKeyCiphertext\" = NULL WHERE \"lydiaBusinessKeyCiphertext\" IS NOT NULL; END IF; END \$\$;" "$database"
  # A boutique checkout attempt's Lydia request ids and the Business it was issued to (migration
  # 101): a `request_uuid` is readable at Lydia with it alone, and a local `.env` may carry
  # production's provider token. "vendorToken" is NOT NULL, so it is blanked rather than nulled -
  # the same live identifier as `associations.lydiaAccountId`. Guarded on the table, because a dump
  # taken before migration 101 reached production has no such table.
  "$sql" "DO \$\$ BEGIN IF to_regclass('product_checkouts') IS NOT NULL THEN UPDATE product_checkouts SET \"requestUuid\" = NULL, \"requestId\" = NULL, \"vendorToken\" = '' WHERE \"requestUuid\" IS NOT NULL OR \"requestId\" IS NOT NULL OR \"vendorToken\" <> ''; END IF; END \$\$;" "$database"
  # Why and when readiness last changed, and the two in-flight markers (migration 118): the copy is
  # not onboarded (above), so it carries no cause for a readiness it does not have, and no marker for
  # a `business/create` or `business/addcashier` it never sent. Guarded on the column, like the key.
  "$sql" "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'associations' AND column_name = 'lydiaReadinessCause') THEN UPDATE associations SET \"lydiaReadinessCause\" = NULL, \"lydiaReadinessAt\" = NULL, \"lydiaEnrolmentStartedAt\" = NULL, \"lydiaResponsableStartedAt\" = NULL, \"lydiaEnrolmentVendorToken\" = NULL WHERE \"lydiaReadinessCause\" IS NOT NULL OR \"lydiaReadinessAt\" IS NOT NULL OR \"lydiaEnrolmentStartedAt\" IS NOT NULL OR \"lydiaResponsableStartedAt\" IS NOT NULL OR \"lydiaEnrolmentVendorToken\" IS NOT NULL; END IF; END \$\$;" "$database"
  # Lydia's stored refusal text and the refusal a clear overruled (migration 207): free text from the
  # provider and an enum cause, blanked with the rest of the readiness state. Guarded on the column,
  # because a dump taken before migration 207 reached production lacks it.
  "$sql" "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'associations' AND column_name = 'lydiaReadinessDetail') THEN UPDATE associations SET \"lydiaReadinessDetail\" = NULL, \"lydiaClearedRefusal\" = NULL WHERE \"lydiaReadinessDetail\" IS NOT NULL OR \"lydiaClearedRefusal\" IS NOT NULL; END IF; END \$\$;" "$database"
  # A Lydia cashier's phone, SEALED under production's secret (migration 118), and the Business it is
  # a cashier of: personal data and a live identifier, blanked like the key above ("unreadable today"
  # is a property of a secret). "vendorToken" is NOT NULL, so it is blanked rather than nulled.
  # Guarded on the table: a dump taken before migration 118 reached production has none.
  "$sql" "DO \$\$ BEGIN IF to_regclass('lydia_cashiers') IS NOT NULL THEN UPDATE lydia_cashiers SET \"phoneSealed\" = NULL, \"vendorToken\" = '' WHERE \"phoneSealed\" IS NOT NULL OR \"vendorToken\" <> ''; END IF; END \$\$;" "$database"
  # Migration 277: an add attempt holds a sealed phone and a Business token; the whole row goes.
  "$sql" "DO \$\$ BEGIN IF to_regclass('lydia_cashier_add_attempts') IS NOT NULL THEN DELETE FROM lydia_cashier_add_attempts; END IF; END \$\$;" "$database"
  # Migration 119: the claim's token (the copy holds no claim, like the marker above) and a
  # Responsable's OTHER number, sealed like `phoneSealed`. Guarded on the columns: a dump taken
  # before migration 119 reached production has neither.
  "$sql" "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'associations' AND column_name = 'lydiaCashierClaimToken') THEN UPDATE associations SET \"lydiaCashierClaimToken\" = NULL WHERE \"lydiaCashierClaimToken\" IS NOT NULL; END IF; END \$\$;" "$database"
  "$sql" "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'lydia_cashiers' AND column_name = 'previousPhoneSealed') THEN UPDATE lydia_cashiers SET \"previousPhoneSealed\" = NULL WHERE \"previousPhoneSealed\" IS NOT NULL; END IF; END \$\$;" "$database"
  # A refund's Lydia transaction (migration 120): the order_ref and Business a form answer was paid
  # through, and the same pair on each refund row. Live identifiers like `product_checkouts`' above;
  # the refund rows' columns are NOT NULL, so they are blanked rather than nulled. Guarded on the
  # column and the table: a dump taken before migration 120 reached production has neither.
  "$sql" "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'submissions' AND column_name = 'lydiaOrderRef') THEN UPDATE submissions SET \"lydiaOrderRef\" = NULL, \"lydiaVendorToken\" = NULL WHERE \"lydiaOrderRef\" IS NOT NULL OR \"lydiaVendorToken\" IS NOT NULL; END IF; END \$\$;" "$database"
  "$sql" "DO \$\$ BEGIN IF to_regclass('lydia_refunds') IS NOT NULL THEN UPDATE lydia_refunds SET \"orderRef\" = '', \"vendorToken\" = '' WHERE \"orderRef\" <> '' OR \"vendorToken\" <> ''; END IF; END \$\$;" "$database"
  # A Lydia account bridge (migration 167, lydia-account-bridge.ts): the standby Business's vendor
  # tokens and sealed key, the same live identifiers as `associations.lydiaAccountId`. The whole row
  # goes: with its Business cleared a copy has no bridge to keep. Guarded on the table: a dump taken
  # before migration 167 reached production has none.
  "$sql" "DO \$\$ BEGIN IF to_regclass('lydia_account_bridges') IS NOT NULL THEN DELETE FROM lydia_account_bridges; END IF; END \$\$;" "$database"
  # The Business a payment was taken on, kept on its record (migration 169): the same live identifier.
  # Guarded on the column: a dump taken before migration 169 has none.
  "$sql" "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'purchase_records' AND column_name = 'lydiaVendorToken') THEN UPDATE purchase_records SET \"lydiaVendorToken\" = NULL WHERE \"lydiaVendorToken\" IS NOT NULL; END IF; END \$\$;" "$database"
  # The platform's Lydia flux ledger (migration 168, lydia-contract-flux.ts): the vendor tokens of the
  # Businesses Canari enrolled, the same live identifiers. Emptied with them. Guarded on the table.
  "$sql" "DO \$\$ BEGIN IF to_regclass('lydia_enrolled_businesses') IS NOT NULL THEN DELETE FROM lydia_enrolled_businesses; END IF; END \$\$;" "$database"
  printf '%s   payment identifiers cleared: 23 columns across associations, purchase_records, submissions, product_checkouts, lydia_cashiers, lydia_refunds; lydia_account_bridges, lydia_enrolled_businesses and lydia_cashier_add_attempts emptied\n' "$prefix"

  # (c) platform_config.payment_provider is left ALONE: it is `lydia` or `disabled`, and the copy
  # keeps the source's choice. With the identifiers above stripped no association is onboarded, so
  # no checkout can start on the copy whichever value it holds.
  printf '%s   platform_config.payment_provider left as-is (no association is onboarded on the copy)\n' "$prefix"
  # The platform's Lydia contract terms (core migration 024, docs/wiki/lydia-contract-flux.md): a
  # CONFIDENTIAL contract, entered by a global admin on the estate it governs. A copy carries no
  # partner's terms, its anniversary included - its counter and its payout estimate say "not
  # configured". Guarded on the column: a dump taken before migration 024 has none.
  "$sql" "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'platform_config' AND column_name = 'lydia_contract') THEN UPDATE platform_config SET lydia_contract_anniversary = NULL, lydia_contract = NULL WHERE lydia_contract IS NOT NULL OR lydia_contract_anniversary IS NOT NULL; END IF; END \$\$;" "$database"
  printf '%s   platform_config Lydia contract terms and anniversary cleared (confidential)\n' "$prefix"

  # (d) EVERY REFERENCE TO AN OBJECT THE COPY DID NOT RECEIVE. The copy fetches a Postgres dump and
  # nothing else - it never touches Garage - so every media id in the restored rows names a blob that
  # exists only in production's store. The rows are not merely incomplete, they are INCONSISTENT, and
  # the product then does exactly the right thing with them: it asks for what its database says
  # exists, and is answered 404.
  #
  # MEASURED, NOT SUPPOSED (2026-09-04, HEAL-NEW-0 on the local estate). Every assertion of that row
  # held and the verdict was still PASS-DIRTY, with 100% of the dirt media: five
  # `[associationLogoCache] fetch failed 404`, one `[PostMedia] media download failed`, and fourteen
  # `GET /api/media/... -> 404`. The affected class is every check that lands on a social feed, which
  # is four whole rungs of the campaign - so this was never one row's noise to disposition, and
  # `ignoringExpectedLog` would have been the same excuse copied into four rungs, which is a wide
  # classifier wearing a per-row costume.
  #
  # CLEARING RATHER THAN COPYING THE BLOBS. Carrying production's object store would drag the half of
  # the estate that the database copy at least keeps behind one deliberate decision, and would buy
  # nothing: an association with no logo and a post with no image are states the product renders
  # correctly and a real user can be in. Self-consistent beats complete.
  #
  # THE URL COLUMNS GO WITH THE IDS, and they are the ones that actually bit. `logoUrl` holds
  # `/api/media/public/<uuid>`, a denormalised mirror of `logoMediaId`, and it is what
  # `associationLogoCache` fetches - so clearing the id alone would have left the 404s exactly where
  # they were. 89 of 89 association logos carried both on the estate this was measured on.
  "$sql" "UPDATE associations SET \"logoMediaId\" = NULL WHERE \"logoMediaId\" IS NOT NULL;" "$database"
  "$sql" "UPDATE associations SET \"logoMediaId2\" = NULL WHERE \"logoMediaId2\" IS NOT NULL;" "$database"
  "$sql" "UPDATE associations SET \"logoUrl\" = NULL WHERE \"logoUrl\" IS NOT NULL;" "$database"
  "$sql" "UPDATE association_calendar_events SET \"imageMediaId\" = NULL WHERE \"imageMediaId\" IS NOT NULL;" "$database"
  "$sql" "UPDATE association_calendar_events SET \"imageUrl\" = NULL WHERE \"imageUrl\" IS NOT NULL;" "$database"
  "$sql" "UPDATE association_products SET \"iconMediaId\" = NULL WHERE \"iconMediaId\" IS NOT NULL;" "$database"
  "$sql" "UPDATE partnership_cards SET \"iconMediaId\" = NULL WHERE \"iconMediaId\" IS NOT NULL;" "$database"
  "$sql" "UPDATE forms SET \"imageMediaId\" = NULL WHERE \"imageMediaId\" IS NOT NULL;" "$database"
  "$sql" "UPDATE forms SET \"imageUrl\" = NULL WHERE \"imageUrl\" IS NOT NULL;" "$database"
  "$sql" "UPDATE channel_workspaces SET \"imageMediaId\" = NULL WHERE \"imageMediaId\" IS NOT NULL;" "$database"
  "$sql" "UPDATE dm_groups SET \"imageMediaId\" = NULL WHERE \"imageMediaId\" IS NOT NULL;" "$database"
  # The two jsonb collections are NOT NULL with a `[]` default, so they are emptied rather than
  # nulled - and compared against that literal rather than measured with `jsonb_array_length`, which
  # ERRORS on a jsonb value that is not an array instead of reporting one.
  "$sql" "UPDATE posts SET \"images\" = '[]'::jsonb WHERE \"images\" <> '[]'::jsonb;" "$database"
  # A COMMENT CAN CARRY AN ATTACHMENT TOO, and it is the one this list did not know about until a
  # campaign row navigated to the dashboard and read the console (see the residue query's own
  # comment). `comments` is an array of objects and the reference is a `media` OBJECT one level down,
  # so there is no column to null: the key is removed from each element and the array rebuilt in
  # order. `jsonb_agg` over no rows answers NULL rather than `[]`, and the column is NOT NULL.
  #
  # THE COMMENT ITSELF STAYS, unlike `association_documents` below, and the difference is that a
  # comment is ADDRESSABLE: replies carry their parent's id in `parentId`, so deleting one orphans
  # whatever hangs off it. A comment left with an empty body renders as an empty bubble, which is a
  # cosmetic oddity in a copy; an orphaned reply is a broken tree in one.
  "$sql" "UPDATE posts SET \"comments\" = coalesce((SELECT jsonb_agg(c - 'media' ORDER BY ord) FROM jsonb_array_elements(\"comments\") WITH ORDINALITY AS t(c, ord)), '[]'::jsonb) WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(\"comments\") c WHERE c ? 'media');" "$database"
  "$sql" "UPDATE channel_messages SET \"attachments\" = '[]'::jsonb WHERE \"attachments\" <> '[]'::jsonb;" "$database"
  # A salon message's DECLARED reel file (migration 122, RC-14): an id of an object the copy never
  # received. Guarded, like the Lydia columns above, because a production older than 122 has no such
  # column; the residue count reads it through `to_jsonb` for the same reason.
  "$sql" "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'channel_messages' AND column_name = 'reelMediaId') THEN UPDATE channel_messages SET \"reelMediaId\" = NULL WHERE \"reelMediaId\" IS NOT NULL; END IF; END \$\$;" "$database"
  # `association_documents` is DELETED rather than nulled, because its `mediaId` is NOT NULL: the row
  # has no way to express "the file is gone", nothing holds a foreign key to it (checked), and a row
  # whose entire content is a download that 404s is not a state a real user can be in.
  "$sql" "DELETE FROM association_documents WHERE \"mediaId\" IS NOT NULL;" "$database"
  printf '%s   media references cleared: a copy carries rows, never the objects behind them\n' "$prefix"
}
