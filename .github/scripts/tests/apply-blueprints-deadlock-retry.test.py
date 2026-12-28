# The blueprint apply re-runs its whole transaction ONCE on a Postgres deadlock and no more
# (infrastructure/authentik/apply-blueprints.py, run()). authentik is not installed here: its modules
# are stubbed, the file is executed up to (not including) its entry point, and run_once is replaced.
# Run by `make test-ci-scripts` through apply-blueprints-deadlock-retry.test.sh.
import contextlib
import io
import sys
import types
from unittest import mock

SRC = "infrastructure/authentik/apply-blueprints.py"


class OperationalError(Exception):
    pass


class DeadlockDetected(Exception):
    pass


def module(name, **attrs):
    mod = types.ModuleType(name)
    mod.__dict__.update(attrs)
    sys.modules[name] = mod
    return mod


module("django.db.utils", OperationalError=OperationalError)
module("psycopg.errors", DeadlockDetected=DeadlockDetected)
for name in (
    "django", "django.apps", "django.db", "psycopg",
    "authentik", "authentik.blueprints", "authentik.blueprints.v1", "authentik.blueprints.v1.common",
    "authentik.blueprints.v1.importer", "authentik.brands", "authentik.brands.models", "authentik.core",
    "authentik.core.models", "authentik.events", "authentik.events.logs", "authentik.flows",
    "authentik.flows.models", "authentik.policies", "authentik.policies.models",
):
    sys.modules[name] = mock.MagicMock()

source = open(SRC, encoding="utf-8").read()
ns = {"MODE": "apply", "BLUEPRINTS": [], "__name__": "apply_blueprints_under_test"}
exec(compile(source.split("# NO TENANT IS ENTERED")[0], SRC, "exec"), ns)

failures = []


def deadlock():
    exc = OperationalError("deadlock detected")
    exc.__cause__ = DeadlockDetected("deadlock detected")
    return exc


def plain():
    exc = OperationalError("connection lost")
    exc.__cause__ = RuntimeError("not a deadlock")
    return exc


def attempt(label, outcomes, expect_calls, expect_raises, expect_lines):
    calls = []

    def run_once():
        calls.append(1)
        outcome = outcomes[len(calls) - 1]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    ns["run_once"] = run_once
    out = io.StringIO()
    raised = None
    with contextlib.redirect_stdout(out):
        try:
            result = ns["run"]()
        except OperationalError as exc:
            raised, result = exc, None
    lines = out.getvalue()
    ok = len(calls) == expect_calls and bool(raised) == expect_raises and all(token in lines for token in expect_lines)
    if not expect_raises:
        ok = ok and result == 0
    print(("  ok   " if ok else "  FAIL ") + label + f" (run_once x{len(calls)}, raised={bool(raised)})")
    if not ok:
        failures.append(label)
        print(lines)


attempt("a clean run is not retried", [0], 1, False, [])
attempt("one deadlock is re-run once, with one WARN", [deadlock(), 0], 2, False, ["WARN deadlock"])
attempt("a second deadlock fails loudly, no third run", [deadlock(), deadlock(), 0], 2, True, ["WARN deadlock"])
attempt("a database error that is not a deadlock is re-raised with an ERROR line", [plain(), 0], 1, True, ["ERROR database error"])
sys.exit(1 if failures else 0)
