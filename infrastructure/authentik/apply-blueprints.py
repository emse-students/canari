# Applies MiConnect's blueprints (infrastructure/authentik/blueprints/) to the authentik it runs in,
# and says exactly what changed.
#
# NOT run directly: `apply-blueprints.sh` pipes this file into `ak shell`, PREFIXED with the two
# names it reads - MODE and BLUEPRINTS (a list of (file name, YAML text)). The blueprints travel on
# stdin with the program, so nothing is mounted into or copied onto the authentik host.
#
# Modes:
#   dry-run   applies everything inside ONE transaction, prints the difference, and ROLLS BACK.
#   apply     the same, and commits.
#   snapshot  prints the normalized state of every object the blueprints name, and changes nothing.
#
# Why not `ak apply_blueprint`: it ignores the return value of `Importer.apply()`, so a blueprint
# that fails to apply exits 0 (read in authentik 2026.8's own command, 2026-09-30). Here a failure
# exits non-zero, with authentik's own log lines.
#
# Why not the worker's discovery: it applies a file only when its hash changes, concurrently with
# anything else that applies it. Every blueprint here carries `instantiate: false`, so this script
# is the ONE thing that applies them, and each release re-applies them all - which is also what
# reverts an edit made by hand in the admin UI.
import hashlib
import json
import re
import sys

from django.apps import apps
from django.db import transaction
from django.db.utils import OperationalError

from authentik.blueprints.v1.common import BlueprintEntry, EntryInvalidError, Env, Find
from authentik.blueprints.v1.importer import Importer
from authentik.brands.models import Brand
from authentik.core.models import PropertyMapping
from authentik.events.logs import capture_logs
from authentik.flows.models import Flow, FlowStageBinding
from authentik.policies.models import PolicyBinding, PolicyBindingModel

# Compared by digest and NEVER printed - a changed secret still shows up as a change.
SECRETS = {"client_secret", "consumer_secret", "key"}
# Not compared at all: a cache of the CAS keys, which authentik refreshes itself from its URL.
CACHES = {"oidc_jwks"}


class Rollback(Exception):
    """Raised on purpose to undo a dry run."""


def log(message):
    print(f"[miconnect-blueprints] {message}", flush=True)


# WHY A FAILURE USED TO SAY NOTHING (read in authentik 2026.11.1, 2026-12-23): `Importer.validate()`
# returns its OWN log list, collected by authentik.events.logs.capture_logs (a contextvar the
# project's structlog processor appends to). Wrapping it in structlog.testing.capture_logs swaps
# the processor chain, so the importer's per-entry warning ("Entry invalid: ..." with the entry and
# the error) did not reach the report and only the bare "Blueprint validation failed" survived.
# So: ONE capture, authentik's own, and the reason is read from its LogEvents and, as a second
# witness, from a validation that RAISES at the first invalid entry.
#
# TWO AUDIENCES. The deploy log is PUBLIC and withholds every value (ak_redact_blueprint_output), so
# a `REASON` line (unindented, kept) is built from an ALLOWLIST: the file, the entry's model, the
# identifier KEYS, the failing field NAMES with the DRF error CODES, and exception CLASS names - never
# a message, an identifier value or a field value (stock DRF/DB messages echo the input). The full
# text goes on INDENTED `DETAIL` lines, which the public filter withholds: read them on the host with
# `apply-blueprints.sh dry-run`, run by hand.
REASON_PREFIX = "REASON"
REASON_MAX = 400
_NAME = re.compile(r"[A-Za-z0-9_.\-]{1,64}")
# Stock DRF/Django error codes: anything else is printed as `invalid` (a custom code can carry text).
STOCK_CODES = frozenset(
    "required invalid unique does_not_exist null blank max_length min_length max_value min_value "
    "invalid_choice incorrect_type incorrect_match not_a_list not_a_dict empty max_string_length "
    "max_digits max_decimal_places max_whole_digits date datetime time overflow no_name "
    "invalid_image unique_together".split()
)
# The only event texts (up to the first colon) printed publicly: authentik's own importer warnings.
KNOWN_EVENT_HEADS = frozenset({"Entry invalid", "Blueprint validation failed", "Invalid blueprint version",
                               "App or Model does not exist", "Integrity error persists on retry",
                               "Entry invalid on retry"})
_SECRET_VALUE = re.compile(
    r"(?i)(" + "|".join(sorted(SECRETS)) + r")(['\"]?\s*[:=]\s*)(\[[^\]]*\]|\{[^}]*\}|'[^']*'|\"[^\"]*\"|[^\s,}]+)"
)


def safe_name(value):
    """A schema name (model, field, identifier key) as is; anything else, however it got here, not."""
    return value if isinstance(value, str) and _NAME.fullmatch(value) else "<redacted>"


def scrub(text):
    """Host-only DETAIL text: one line, a secret field's value removed, bounded."""
    text = _SECRET_VALUE.sub(lambda m: f"{m.group(1)}{m.group(2)}<hidden>", " ".join(str(text).split()))
    return text[: REASON_MAX * 3]


def error_codes(detail, prefix="", depth=0):
    """`field=code,code` for every failing DRF field: names and stock codes only, never a message.
    Top-level field names come from the model and are shape-checked; a key BELOW them is a key of a
    JSON field's own content (user data), so it prints as `<redacted>`."""
    out = []
    if isinstance(detail, dict):
        for field, sub in detail.items():
            name = safe_name(str(field)) if depth == 0 else "<redacted>"
            out += error_codes(sub, f"{prefix}{name}.", depth + 1)
    elif isinstance(detail, (list, tuple)):
        codes = []
        for item in detail:
            if isinstance(item, (dict, list, tuple)):
                out += error_codes(item, prefix, depth)
                continue
            code = getattr(item, "code", None)
            codes.append(code if isinstance(code, str) and code in STOCK_CODES else "invalid")
        if codes:
            out.append(f"{prefix.rstrip('.') or '_'}={','.join(sorted(set(codes)))}")
    return out


def entry_label(entry):
    """`model [identifier keys]` of an entry given as the object or as its sanitized dict: no values."""
    get = entry.get if isinstance(entry, dict) else lambda key, default=None: getattr(entry, key, default)
    model, identifiers = get("model"), get("identifiers")
    if not model:
        return ""
    # Identifier keys are written by the repository's own blueprints (public), shape-checked anyway.
    keys = sorted(safe_name(str(k)) for k in identifiers) if isinstance(identifiers, dict) else []
    return f"{safe_name(str(model))} keys={','.join(keys)}"


def reason_lines(file_name, events, raised=None):
    """The PUBLIC reasons of a failed validation: one `REASON` line per warning, allowlisted fields only.

    `events` are the importer's LogEvents (or dicts); `raised` the EntryInvalidError a second,
    raising validation produced, or None. The event text is cut at its first colon (what follows is
    the exception message, which can echo a value) and kept only if it is a known authentik importer message.
    """
    lines = []
    for ev in events:
        get = ev.get if isinstance(ev, dict) else lambda key, default=None, ev=ev: getattr(ev, key, default)
        attrs = get("attributes", None) or {}
        level = str(get("log_level", "") or "").lower()
        if level not in ("warning", "error", "critical"):
            continue
        head = str(get("event", "")).split(":", 1)[0].strip()
        parts = [f"{safe_name(file_name)} {level}: {head if head in KNOWN_EVENT_HEADS else '<event>'}"]
        label = entry_label(attrs["entry"]) if attrs.get("entry") is not None else ""
        if label:
            parts.append(f"entry {label}")
        error = attrs.get("error")
        if error is not None and not isinstance(error, (str, dict)):
            parts.append(f"error={type(error).__name__}")
            codes = error_codes(getattr(getattr(error, "validation_error", None), "detail", None))
            if codes:
                parts.append("fields " + " ".join(codes))
        lines.append(f"{REASON_PREFIX} " + " | ".join(parts))
    if raised is not None:
        codes = error_codes(getattr(getattr(raised, "validation_error", None), "detail", None))
        lines.append(
            f"{REASON_PREFIX} {safe_name(file_name)} raising validation: {type(raised).__name__} "
            f"model={safe_name(str(raised.entry_model))}" + (" fields " + " ".join(codes) if codes else "")
        )
    if not lines:
        lines.append(
            f"{REASON_PREFIX} {safe_name(file_name)} validation returned False with no entry warning and no raising entry: "
            "a path of the importer that logs nothing (a save that lost a race, or a model it cannot resolve)"
        )
    return [line[:REASON_MAX] for line in lines]


def explain_failure(file_name, importer, events, valid):
    """Print why `file_name` did not apply. `valid` says whether the FIRST validation passed (then the
    failure was at apply time). A second, RAISING validation names the first invalid entry; if it
    passes, the failure did not reproduce, which is itself evidence (a transient)."""
    log(f"explain_failure {safe_name(file_name)}: valid={valid}, {len(events)} log event(s)")
    raised, recheck, host_detail = None, "not run", ""
    try:
        valid_again, _ = importer.validate(raise_validation_errors=True)
        if valid:
            recheck = "validation passed twice: the failure was at apply time"
        elif valid_again:
            recheck = "passed again: the failure did not reproduce, so it depends on something outside the files"
        else:
            recheck = "failed again with no raising entry"
    except EntryInvalidError as exc:
        raised, recheck, host_detail = exc, "failed again", f"{exc} detail={getattr(exc.validation_error, 'detail', None)}"
    except Exception as exc:  # noqa: BLE001 - reported below with its class, never swallowed
        recheck, host_detail = f"raised {type(exc).__name__}", str(exc)
    for line in reason_lines(file_name, events, raised):
        log(line)
    log(f"{REASON_PREFIX} {safe_name(file_name)} second validation: {recheck}")
    log(f"{REASON_PREFIX} {safe_name(file_name)} full text is withheld here: run apply-blueprints.sh dry-run on the host")
    for ev in events:
        text = ev.get("event") if isinstance(ev, dict) else getattr(ev, "event", "")
        attrs = (ev.get("attributes") if isinstance(ev, dict) else getattr(ev, "attributes", None)) or {}
        error = attrs.get("error", "")
        log(f"  DETAIL {scrub(f'{text} {error}')}")
    if host_detail:
        log(f"  DETAIL {scrub(host_detail)}")


def concrete(obj):
    manager = obj.__class__.objects
    return manager.get_subclass(pk=obj.pk) if hasattr(manager, "get_subclass") else obj


def natural(obj):
    """How an object is named on ANY instance: its slug, its managed id, or its name."""
    obj = concrete(obj)
    # A bare binding target: named by the child it is (a child inherits these accessors, and an
    # application asked for its own `application` would answer itself, forever).
    if type(obj) is PolicyBindingModel:
        for child in ("flow", "flowstagebinding", "application"):
            if hasattr(obj, child):
                return natural(getattr(obj, child))
    if isinstance(obj, FlowStageBinding):
        return f"binding({natural(obj.target)} #{obj.order} {natural(obj.stage)})"
    if isinstance(obj, PolicyBinding):
        # A binding names a policy, a group or a user (the `acces-<app>` groups of 60-applications.yaml).
        bound = obj.policy or obj.group or obj.user
        return f"policy-binding({natural(obj.target)} #{obj.order} {natural(bound)})"
    if isinstance(obj, PropertyMapping) and obj.managed:
        return f"managed:{obj.managed}"
    if isinstance(obj, Brand):
        return f"brand:{obj.domain}"
    for key in ("slug", "name"):
        if hasattr(obj, key):
            return f"{obj._meta.label_lower}:{getattr(obj, key)}"
    return f"{obj._meta.label_lower}:{obj.pk}"


def normalized(obj):
    """An object's attributes with every relation replaced by its natural name."""
    obj = concrete(obj)
    out = {}
    for name, value in BlueprintEntry.from_model(obj).attrs.items():
        if name in CACHES or name == "pbm_uuid":
            continue
        # authentik's token serializer overwrites `expires` at every apply (the default API-token
        # duration), and a token with `expiring: false` never reads it - so it is noise that would
        # make a blueprint holding one report a change forever.
        if name == "expires" and getattr(obj, "expiring", None) is False:
            continue
        if name in SECRETS:
            out[name] = "secret:" + hashlib.sha256(str(value or "").encode()).hexdigest() if value else None
            continue
        try:
            field = obj._meta.get_field(name)
        except Exception:
            field = None
        # Relations are read from the OBJECT, never re-looked-up from the serialized value: a policy
        # binding's serializer renders its target with the CHILD's pk, which is not the pk the
        # target column holds (pbm_uuid).
        if field is not None and field.is_relation:
            if getattr(field.remote_field, "parent_link", False):
                continue
            if field.many_to_many or field.one_to_many:
                value = sorted(natural(o) for o in getattr(obj, name).all())
            else:
                related = getattr(obj, name)
                value = natural(related) if related is not None else None
        out[name] = value
    return out


def entry_model(entry, blueprint):
    return apps.get_model(*entry.get_model(blueprint).split("."))


def rename_of(entry, blueprint):
    """(model, key, old, new) when the entry is a RENAME - conditioned, found by `pk: !Find [model,
    [key, old]]`, and giving that key a new value (the blueprints' RENAMES blocks) - else None. By pk
    because authentik merges the identifiers back into the attributes: an entry found by `key: old`
    would write the old value straight back."""
    identifiers = entry.identifiers or {}
    find = identifiers.get("pk")
    if not entry.conditions or len(identifiers) != 1 or not isinstance(find, Find) or len(find.conditions) != 1:
        return None
    key, old = find.conditions[0]
    new = (entry.attrs or {}).get(key)
    if not isinstance(old, str) or not isinstance(new, str) or old == new:
        return None
    return entry_model(entry, blueprint)._meta.label_lower, key, old, new


def entry_object(entry, blueprint, renames):
    """The object an entry names, or None when it does not exist (yet). An object still under the
    name a RENAME entry gives away is found by that old name, so the rename reads as a change."""
    identifiers = entry.get_identifiers(blueprint)
    # Before the renames run, a !Find on a NEW name finds nothing - a binding to a renamed stage
    # would read as created. Such a reference is looked up again under the old names.
    olds = {new: old for (_, _, new), old in renames.items()}
    for key, value in list(identifiers.items()):
        raw = (entry.identifiers or {}).get(key)
        if value is None and isinstance(raw, Find) and olds:
            found = apps.get_model(*raw.model_name.split(".")).objects.filter(**{k: olds.get(v, v) for k, v in raw.conditions}).first()
            identifiers[key] = found.pk if found else None
    if any(value is None for value in identifiers.values()):
        return None
    model = entry_model(entry, blueprint)
    obj = model.objects.filter(**identifiers).first()
    if obj is None and len(identifiers) == 1:
        ((key, value),) = identifiers.items()
        old = renames.get((model._meta.label_lower, key, value))
        if old is not None:
            obj = model.objects.filter(**{key: old}).first()
    return obj


def importers():
    for file_name, text in BLUEPRINTS:  # noqa: F821 - prefixed by apply-blueprints.sh
        yield file_name, Importer.from_string(text)


def snapshot():
    state = {}
    loaded = list(importers())
    renames = {}
    for _, importer in loaded:
        for entry in importer.blueprint.iter_entries():
            rename = rename_of(entry, importer.blueprint)
            if rename:
                renames[rename[0], rename[1], rename[3]] = rename[2]
    for file_name, importer in loaded:
        # Keyed by POSITION, so a renamed object reads as a change rather than as one gone and one new.
        for index, entry in enumerate(importer.blueprint.iter_entries()):
            if rename_of(entry, importer.blueprint):
                continue
            obj = entry_object(entry, importer.blueprint, renames)
            key = f"{file_name}#{index:02d} {entry_model(entry, importer.blueprint)._meta.label_lower}"
            state[key] = {"_is": natural(obj), **normalized(obj)} if obj else None
    return state


def unresolved_tags(value, entry, blueprint, path="attrs", finds=True):
    """Every !Find that matches NOTHING and every !Env that is unset. authentik resolves both to null
    and carries on, so a mistyped name would silently clear a nullable reference and a missing
    variable would blank a secret - both are refused here. `finds=False` asks the !Env half only."""
    if isinstance(value, Find):
        if finds and value.resolve(entry, blueprint) is None:
            yield f"{path}: !Find {value.model_name} {value.conditions}"
    elif isinstance(value, Env):
        if not value.resolve(entry, blueprint):
            yield f"{path}: !Env {value.key} is unset in the worker's environment"
    elif isinstance(value, dict):
        for key, inner in value.items():
            yield from unresolved_tags(inner, entry, blueprint, f"{path}.{key}", finds)
    elif isinstance(value, (list, tuple)):
        for index, inner in enumerate(value):
            yield from unresolved_tags(inner, entry, blueprint, f"{path}[{index}]", finds)


def refuse_unresolved(finds):
    """Logs every unresolved tag of every blueprint and raises if there is one.

    Asked TWICE. BEFORE anything applies, for the !Env tags only (`finds=False`): a variable needs no
    object to resolve, and an unset one reaches authentik as null, where a non-nullable field fails
    with a serializer error naming the FIELD and never the variable (`'key': ['This field may not be
    null.']`, 2026-11-11). AFTER everything applied, for both kinds: a !Find may name an object an
    earlier entry creates."""
    missing = []
    for file_name, importer in importers():
        for entry in importer.blueprint.iter_entries():
            # A rename's own !Find names the OLD object, which is gone once it has run.
            if rename_of(entry, importer.blueprint):
                continue
            missing.extend(f"{file_name} {m}" for m in unresolved_tags(entry.attrs, entry, importer.blueprint, finds=finds))
            missing.extend(f"{file_name} {m}" for m in unresolved_tags(entry.identifiers, entry, importer.blueprint, "identifiers", finds))
    if missing:
        for line in missing:
            log(f"UNRESOLVED {line}")
        raise RuntimeError(f"{len(missing)} tag(s) resolved to nothing")


def exact_role_permissions():
    """Revokes every GLOBAL permission a blueprint role holds beyond its `permissions:` list, and
    returns one line per revocation.

    authentik ASSIGNS a role's listed permissions and never removes one (`RoleSerializer.update` calls
    `assign_perms` only, read in 2026.8.6), so a permission dropped from a blueprint would stay
    granted on every instance that ever had it - the instance a release upgrades. Here the list is
    the role's whole grant: the upgrade test (PREVIOUS_REF) and the token tests prove it on the
    upgraded instance.

    Each revocation is also RECORDED on the instance, as an authentik Event
    `custom_role_permission_revoked` (role, permission) in the same transaction - a dry run rolls it
    back with the rest. It is durable evidence of WHEN a write path closed: editor-reach.py accepts
    an older write of the profile editor through a permission only if it predates that Event."""
    from django.contrib.auth.models import Permission  # noqa: F401 - the FK below
    from guardian.models import RoleModelPermission

    from authentik.events.models import Event
    from authentik.rbac.models import Role

    revoked = []
    for file_name, importer in importers():
        for entry in importer.blueprint.iter_entries():
            if entry_model(entry, importer.blueprint) is not Role or "permissions" not in (entry.attrs or {}):
                continue
            role = Role.objects.get(name=entry.identifiers["name"])
            wanted = set(entry.attrs["permissions"])
            held = {
                f"{row.permission.content_type.app_label}.{row.permission.codename}"
                for row in RoleModelPermission.objects.filter(role=role).select_related("permission__content_type")
            }
            for extra in sorted(held - wanted):
                role.remove_perms(extra)
                Event.new("role_permission_revoked", app="miconnect", role=role.name, permission=extra).save()
                revoked.append(f"REVOKED  {file_name} role {role.name}: {extra}")
    return revoked


def exact_instance_settings():
    """Writes the instance settings no blueprint can name, and returns one line per change.

    authentik does not let a blueprint touch them (2026.11: `Model SystemSettings not allowed`, read
    2026-12-22), so each is set here, inside the same transaction as the blueprints - a dry run rolls
    it back, a daily drift check sees a hand edit revert as a change. Today: IMPERSONATION IS OFF
    (owner, 2026-10-23), so an administrator cannot open a session as another person.

    Two homes, one meaning: authentik 2026.11 keeps the settings in a singleton `SystemSettings`
    row (pk 1); 2026.8 keeps them on the tenant row whose `schema_name` is `public` (2026.11's own
    first migration copies from it; its `Tenant` has no `default` field, probed on 2026.8.7). Production
    runs 2026.11; the 2026.8 branch stays for the documented way back (the pre-upgrade dump restore)
    and for the CI upgrade leg, whose previous tree can run on 2026.8.

    A failure is a RuntimeError naming the cause, so the public log says why and the whole transaction
    rolls back (fail closed). authentik caches the settings per process for about 30 s, so the
    switch takes effect that long after the commit."""
    try:
        try:
            from authentik.admin.models import SystemSettings

            row, where = SystemSettings.objects.get(pk=True), "system settings"
        except ImportError:
            from authentik.tenants.models import Tenant

            row, where = Tenant.objects.get(schema_name="public"), "public tenant"
        if not row.impersonation:
            return []
        row.impersonation = False
        row.save(update_fields=["impersonation"])
    except Exception as exc:  # noqa: BLE001 - re-raised below with the cause named, never swallowed
        raise RuntimeError(f"instance settings could not be written: {type(exc).__name__}: {exc}") from exc
    return [f"CHANGED  {where} .impersonation: true -> false"]


def retire_unused_docker_connections():
    """Deletes every Docker service connection no outpost uses, and returns one line per deletion.

    The Docker socket left the worker on 2026-09-24, but authentik had made a "Local Docker
    connection" while it was mounted, and its monitor task has failed with `DockerException` every
    couple of minutes since: the only error line the worker writes (noise, owner decision of
    2026-10-31: delete it). No blueprint can name it (it is authentik's own object), so it is retired
    here, in the same transaction as the blueprints - a dry run rolls it back.

    AN ALLOWLIST, NOT A SWEEP: only a connection that NO outpost references goes. One an outpost
    uses is kept and logged, since deleting it would stop that outpost; authentik recreates the local
    connection only when it finds the socket, so nothing refills a deleted one."""
    from authentik.outposts.models import DockerServiceConnection, Outpost

    retired = []
    for connection in DockerServiceConnection.objects.all():
        users = list(Outpost.objects.filter(service_connection=connection).values_list("name", flat=True))
        if users:
            log(f"docker connection {connection.name!r} kept: used by outpost(s) {', '.join(users)}")
            continue
        name = connection.name
        connection.delete()
        retired.append(f"DELETED  docker connection {name!r} (no outpost uses it)")
    return retired


def diff(before, after):
    changes = []
    for key in sorted(set(before) | set(after)):
        old, new = before.get(key), after.get(key)
        if old == new:
            continue
        if old is None:
            changes.append(f"CREATED  {key}")
            continue
        if new is None:
            changes.append(f"DELETED  {key} ({old.get('_is')})")
            continue
        for field in sorted(set(old or {}) | set(new or {})):
            if field in SECRETS and (old or {}).get(field) != (new or {}).get(field):
                changes.append(f"CHANGED  {key} .{field}: (a secret - value not shown)")
                continue
            if (old or {}).get(field) != (new or {}).get(field):
                changes.append(f"CHANGED  {key} .{field}: {json.dumps((old or {}).get(field), ensure_ascii=False, default=str)[:300]} -> {json.dumps((new or {}).get(field), ensure_ascii=False, default=str)[:300]}")
    return changes


def is_deadlock(exc):
    """True when `exc` is Postgres choosing this transaction as a deadlock victim (a typed check on
    the driver's own error class, never on the message)."""
    from psycopg.errors import DeadlockDetected

    return isinstance(exc, OperationalError) and isinstance(exc.__cause__, DeadlockDetected)


def run():
    # WHY ONE TYPED RETRY (CI run 52322888704, 2026-12-28): deleting an object cascades to its
    # `authentik_tasks_task` rows (the monitor task, outpost_controller), which the worker updates on
    # its own schedule, locking those rows and the object's in an order this transaction cannot
    # choose. Postgres then aborts ONE side as a deadlock victim. The whole transaction is atomic
    # and idempotent (it only converges state), so it is run again from the top, ONCE: the worker's
    # conflicting task has finished by then, and a second deadlock is a real defect that must fail
    # the apply, not loop.
    try:
        return run_once()
    except OperationalError as exc:
        if not is_deadlock(exc):
            log(f"ERROR database error, not a deadlock: {exc}")
            raise
        log("WARN deadlock with the authentik worker (Postgres aborted this transaction, nothing was written): running the whole apply once more")
    return run_once()


def run_once():
    if MODE == "snapshot":  # noqa: F821
        state = snapshot()
        for attrs in state.values():
            for field in SECRETS & set(attrs or {}):
                attrs[field] = "<set>" if attrs[field] else "<empty>"
        print(json.dumps(state, ensure_ascii=False, sort_keys=True, indent=1, default=str))
        return 0
    try:
        with transaction.atomic():
            refuse_unresolved(finds=False)
            before = snapshot()
            for file_name, importer in importers():
                valid, validation_logs = importer.validate()
                with capture_logs() as apply_logs:
                    applied = valid and importer.apply()
                if not applied:
                    log(f"FAILED to apply {file_name}")
                    explain_failure(file_name, importer, list(validation_logs) + list(apply_logs), valid)
                    raise RuntimeError(f"{file_name} did not apply")
                log(f"applied {file_name}")
            refuse_unresolved(finds=True)
            # A rename that did not run leaves the old object AND a new one built beside it.
            left = []
            for file_name, importer in importers():
                for entry in importer.blueprint.iter_entries():
                    rename = rename_of(entry, importer.blueprint)
                    if rename and entry_model(entry, importer.blueprint).objects.filter(**{rename[1]: rename[2]}).exists():
                        left.append(f"{file_name} {rename[0]} {rename[1]}={rename[2]!r} still exists beside {rename[3]!r}")
            if left:
                for line in left:
                    log(f"NOT RENAMED {line}")
                raise RuntimeError(f"{len(left)} rename(s) left the old object")
            revoked = exact_role_permissions() + exact_instance_settings() + retire_unused_docker_connections()
            changes = revoked + diff(before, snapshot())
            for line in changes:
                log(line)
            log(f"{len(changes)} change(s)")
            if MODE == "dry-run":  # noqa: F821
                raise Rollback()
    except Rollback:
        log("dry run: rolled back, nothing was written")
    return 0


# NO TENANT IS ENTERED: `ak shell` already runs on the one schema authentik uses. authentik 2026.11
# removed multi-tenancy (its `Tenant` model is gone), and on 2026.8 - which the restore of the pre-upgrade
# dump and the CI upgrade leg can still run - the instance never enabled it, so the only tenant is the public schema `ak shell` starts in.
try:
    sys.exit(run())
except RuntimeError as exc:
    log(f"ERROR {exc}")
    sys.exit(1)
