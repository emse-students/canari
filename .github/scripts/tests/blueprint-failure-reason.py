# Asserts the failure report of infrastructure/authentik/apply-blueprints.py without authentik.
#
# The applier runs inside `ak shell` and imports authentik at the top, so this test extracts ONLY the
# pure reporting helpers from the file by AST and runs them against stand-ins for the importer, its
# LogEvents and EntryInvalidError. The PUBLIC report is an allowlist (model, identifier keys, field
# names, error codes, class names); the adversarial strings below are the ones a denylist let through.
#
# Usage: python blueprint-failure-reason.py <apply-blueprints.py>            run the assertions
#        python blueprint-failure-reason.py <apply-blueprints.py> --dump     print what the deploy would
#            print for a failure full of adversarial values (authentik-release.test.sh pipes it through
#            the real awk filter and asserts no value survives)
import ast
import re
import sys

source = open(sys.argv[1], encoding="utf-8").read()
tree = ast.parse(source)
FUNCS = {"log", "safe_name", "scrub", "error_codes", "entry_label", "reason_lines", "explain_failure"}
ASSIGNED = {"SECRETS", "REASON_PREFIX", "REASON_MAX", "_NAME", "STOCK_CODES", "KNOWN_EVENT_HEADS", "_SECRET_VALUE"}
chunks = []
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name in FUNCS:
        chunks.append(ast.get_source_segment(source, node))
    if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in ASSIGNED for t in node.targets):
        chunks.append(ast.get_source_segment(source, node))


class ErrorDetail(str):
    def __new__(cls, text, code):
        obj = super().__new__(cls, text)
        obj.code = code
        return obj


class ValidationError(Exception):
    def __init__(self, detail):
        super().__init__(str(detail))
        self.detail = detail


class EntryInvalidError(Exception):
    def __init__(self, msg, entry_model, entry_id, detail):
        super().__init__(msg)
        self.entry_model, self.entry_id = entry_model, entry_id
        self.validation_error = ValidationError(detail)


class Event:
    def __init__(self, event, log_level, attributes):
        self.event, self.log_level, self.attributes = event, log_level, attributes


ns = {"re": re, "EntryInvalidError": EntryInvalidError}
exec("\n".join(chunks), ns)

# Values that must never reach the public log, each in the shape a stock message echoes it.
LEAKS = [
    "pa'ss-word", "abc def ghi", "hunter2-token", "https://callback.example/cb", "Object-Named-Zed",
    "slug-value-77", "key-data-material", "p@ss=w0rd",
]
detail = {
    "oidc_well_known_url": [ErrorDetail("Connection to https://callback.example/cb timed out", "invalid")],
    "slug": [ErrorDetail("Key (slug)=(slug-value-77) already exists", "unique")],
    "policy": [ErrorDetail('Object with name=Object-Named-Zed does not exist', "does_not_exist")],
    "pk": [ErrorDetail('Invalid pk "hunter2-token" - object does not exist', "weird code with spaces")],
}
entry = {
    "model": "authentik_sources_oauth.oauthsource",
    "identifiers": {"slug": "slug-value-77", "name": "Object-Named-Zed", "password": "p@ss=w0rd"},
    "attrs": {"client_secret": "pa'ss-word", "consumer_secret": "abc def ghi", "key_data": "key-data-material"},
}
exc = EntryInvalidError(
    "Serializer errors {'client_secret': \"pa'ss-word\"} consumer_secret: abc def ghi token=hunter2-token",
    "authentik_sources_oauth.oauthsource", "Object-Named-Zed", detail,
)
events = [
    Event("Blueprint validation failed", "warning", {}),
    Event("Entry invalid: Serializer errors consumer_secret: abc def ghi password=p@ss=w0rd", "warning",
          {"entry": entry, "error": exc}),
    Event("Starting blueprint import validation", "debug", {}),
]


class Importer:
    def __init__(self, outcome):
        self.outcome = outcome

    def validate(self, raise_validation_errors=False):
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome, []


if "--dump" in sys.argv:
    ns["log"] = lambda message: print(f"[miconnect-blueprints] {message}")
    ns["explain_failure"]("30-sources.yaml", Importer(exc), events, False)
    sys.exit(0)

failures = 0


def check(name, ok):
    global failures
    print(("  ok   " if ok else "  FAIL  ") + name)
    failures += 0 if ok else 1


printed = []
ns["log"] = lambda message: printed.append(message)
ns["explain_failure"]("30-sources.yaml", Importer(exc), events, False)
public = [l for l in printed if not l.startswith("  ")]
host = [l for l in printed if l.startswith("  ")]
public_text = "\n".join(public)

check("the public lines are REASON lines (and the one counter line)", all(l.startswith(("REASON ", "explain_failure ")) for l in public))
check("no adversarial value reaches a public line", not [v for v in LEAKS if v in public_text])
check("the failing entry's model and identifier KEYS are named", "authentik_sources_oauth.oauthsource keys=name,password,slug" in public_text)
check("the failing field names and DRF codes are named", "oidc_well_known_url=invalid" in public_text and "slug=unique" in public_text and "policy=does_not_exist" in public_text)
check("a code that is not a plain code is reported as 'invalid', never as text", "pk=invalid" in public_text)
check("the exception class is named, not its message", "EntryInvalidError" in public_text)
check("each public line is one bounded line", all("\n" not in l and len(l) <= 400 + 20 for l in public))
check("the public lines say where the full text is", "run apply-blueprints.sh dry-run on the host" in public_text)
check("the full text is on indented DETAIL lines (withheld publicly)", len(host) >= 2 and all("DETAIL" in l for l in host))
check("a quoted secret field value is scrubbed even on the host", "<hidden>" in "\n".join(host) and "pa'ss-word" not in "\n".join(host))

dict_lines = ns["reason_lines"]("f.yaml", [{"event": "x", "log_level": "warning", "attributes": {}}])
check("a plain dict event is read too", dict_lines[0].startswith("REASON f.yaml warning: <event>"))

silent = ns["reason_lines"]("20-x.yaml", [Event("dbg", "debug", {})])
hunt = ns["reason_lines"]("20-x.yaml", [Event("Object named hunter", "warning", {})])
check("an event text that is not a known authentik message prints <event>", "<event>" in hunt[0] and "hunter" not in hunt[0])
nested = ns["error_codes"]({"attrs": {"nested": {"hunter2": [ErrorDetail("x", "required")]}}, "name": [ErrorDetail("y", "hunter-custom-code")]})
check("a key below the first level is redacted, a custom code is 'invalid', a stock code stays", nested == ["attrs.<redacted>.<redacted>=required", "name=invalid"])
check("a top-level field name is shape-checked", ns["error_codes"]({"bad name": [ErrorDetail("z", "unique")]}) == ["<redacted>=unique"])

check("a failure with no entry warning says so instead of staying silent", "no entry warning" in silent[0])

weird = ns["reason_lines"]("20-x.yaml", [Event("Entry invalid: secret", "warning", {"entry": {"model": "a b c", "identifiers": {"x y": 1}}})])
check("a model or key that is not a plain name is redacted", "a b c" not in weird[0] and "x y" not in weird[0])

printed.clear()
ns["explain_failure"]("30-sources.yaml", Importer(True), events, False)
check("a first failure that does not reproduce is reported as such", any("did not reproduce" in p for p in printed))
printed.clear()
ns["explain_failure"]("30-sources.yaml", Importer(True), events, True)
check("a validation that passed but an apply that failed is NOT called a transient", any("failure was at apply time" in p for p in printed) and not any("did not reproduce" in p for p in printed))
printed.clear()
ns["explain_failure"]("30-sources.yaml", Importer(RuntimeError("db gone token=hunter2-token")), [], False)
check("an unexpected error of the second pass: its class is public, its text is not", any("raised RuntimeError" in p for p in printed if not p.startswith("  ")) and not any("hunter2-token" in p for p in printed if not p.startswith("  ")))

sys.exit(1 if failures else 0)
