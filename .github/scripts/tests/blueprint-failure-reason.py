# Asserts the failure report of infrastructure/authentik/apply-blueprints.py without authentik.
#
# The applier runs inside `ak shell` and imports authentik at the top, so this test extracts ONLY the
# pure reporting helpers (scrub, entry_label, reason_lines, explain_failure) from the file by AST and
# runs them against stand-ins for the importer, its LogEvents and EntryInvalidError.
#
# Usage: python blueprint-failure-reason.py <path to apply-blueprints.py>
import ast
import re
import sys

source = open(sys.argv[1], encoding="utf-8").read()
tree = ast.parse(source)
WANTED = {"scrub", "entry_label", "reason_lines", "explain_failure"}
ASSIGNED = {"SECRETS", "REASON_PREFIX", "REASON_MAX", "_SECRET_VALUE"}
chunks = []
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name in WANTED | {"log"}:
        chunks.append(ast.get_source_segment(source, node))
    if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in ASSIGNED for t in node.targets):
        chunks.append(ast.get_source_segment(source, node))


class EntryInvalidError(Exception):
    def __init__(self, msg, entry_model, entry_id, detail):
        super().__init__(msg)
        self.entry_model, self.entry_id = entry_model, entry_id
        self.validation_error = type("V", (), {"detail": detail})()


class Event:
    def __init__(self, event, log_level, attributes):
        self.event, self.log_level, self.attributes = event, log_level, attributes


ns = {"re": re, "EntryInvalidError": EntryInvalidError}
exec("\n".join(chunks), ns)

failures = 0


def check(name, ok):
    global failures
    print(("  ok   " if ok else "  FAIL  ") + name)
    failures += 0 if ok else 1


SECRET = "s3cr3t-value-123"
entry_dict = {
    "model": "authentik_sources_oauth.oauthsource",
    "identifiers": {"slug": "cas-emse", "consumer_secret": SECRET},
    "attrs": {"consumer_secret": SECRET},
}
events = [
    Event("Blueprint validation failed", "warning", {}),
    Event("Entry invalid: Serializer errors {'oidc_well_known_url': ['Connection timed out']}", "warning",
          {"entry": entry_dict, "error": f"consumer_secret='{SECRET}' broke"}),
    Event("Starting blueprint import validation", "debug", {}),
]
lines = ns["reason_lines"]("30-sources.yaml", events)
text = "\n".join(lines)
check("every warning becomes one REASON line, the debug event none", len(lines) == 2 and all(l.startswith("REASON ") for l in lines))
check("the failing entry's model and identifiers are named", "authentik_sources_oauth.oauthsource" in text and "cas-emse" in text)
check("the serializer's reason is printed", "Connection timed out" in text)
check("a secret value never is, in identifiers or in the error", SECRET not in text)
check("each line is one line, bounded", all("\n" not in l and len(l) <= len("REASON ") + ns["REASON_MAX"] for l in lines))

dict_lines = ns["reason_lines"]("f.yaml", [{"event": "x", "log_level": "warning", "attributes": {"app": "a", "model": "m"}}])
check("a plain dict event is read too", "app=a" in dict_lines[0] and "model=m" in dict_lines[0])

exc = EntryInvalidError("Serializer errors", "authentik_flows.flow", "flow-1", {"slug": ["taken"]})
raised = ns["reason_lines"]("20-x.yaml", [], exc)
check("a raising validation names the entry and its detail", "authentik_flows.flow" in raised[0] and "taken" in raised[0])

silent = ns["reason_lines"]("20-x.yaml", [Event("dbg", "debug", {})])
check("a failure with no entry warning says so instead of staying silent", "no entry warning" in silent[0])


class Importer:
    def __init__(self, outcome):
        self.outcome = outcome

    def validate(self, raise_validation_errors=False):
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome, []


printed = []
ns["log"] = lambda message: printed.append(message)
ns["explain_failure"]("30-sources.yaml", Importer(True), events)
check("a failure that does not reproduce is reported as such", any("did not reproduce" in p for p in printed))
printed.clear()
ns["explain_failure"]("30-sources.yaml", Importer(exc), [])
check("a reproducing failure prints the raised entry", any("flow-1" in p for p in printed) and any("failed again" in p for p in printed))
printed.clear()
ns["explain_failure"]("30-sources.yaml", Importer(RuntimeError("db gone")), [])
check("an unexpected error of the second pass is named, not swallowed", any("RuntimeError: db gone" in p for p in printed))

sys.exit(1 if failures else 0)
