# NO APPLY TOUCHES A LIVE CLIENT SECRET (2026-11-30). Run by test-blueprints.sh through `ak shell`
# around the SECOND apply, with a first line `MODE = "set"` or `MODE = "check"` prepended.
#
# The blueprints never name an OAuth2 provider's `client_secret` (50-providers.yaml): a secret made on
# production, by authentik or by hand, must survive every release - a rotated or blanked one would
# lock its client out. `set` gives every provider a secret no apply could produce; `check` proves each
# is still exactly that after the apply. The values are never printed.
#
# Prints SECRETS-SET / SECRETS-KEPT, or raises.
from authentik.providers.oauth2.models import OAuth2Provider

MODE = globals().get("MODE")
assert MODE in ("set", "check"), f"MODE must be set or check, not {MODE!r}"


def expected(provider):
    """A secret the rig chooses, distinct per provider, that no blueprint or default would write."""
    return f"rig-secret-kept-{provider.pk}-{provider.name}"


providers = list(OAuth2Provider.objects.all())
assert providers, "no OAuth2 provider - the blueprints were not applied"
if MODE == "set":
    for provider in providers:
        provider.client_secret = expected(provider)
        provider.save()
    ak_marker("SECRETS-SET")
else:
    changed = [p.name for p in providers if p.client_secret != expected(p)]
    assert not changed, f"an apply rewrote the client secret of: {', '.join(changed)}"
    ak_marker("SECRETS-KEPT")
