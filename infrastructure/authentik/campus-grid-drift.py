# DOES MICONNECT HOLD THE GRID CANARI PUBLISHES? (WP-D1b) Run by campus-grid-drift.sh in the worker's `ak shell`.
# Read-only. PUBLIC is the body of Canari's `GET /api/public/campus-grid` (prefixed by the shell script, base64
# decoded); the stored copy is the `grid` attribute of the group `canari-campus-grid`, which Canari writes on
# every admin change and at its start-up (85-campus-grid.yaml). The enrolment offers the STORED copy, so a
# difference is a sign-up page that offers what the platform settings no longer say.
# It then has THIS authentik evaluate the enrolment's three STORED expressions (campus choices, formation choices
# per campus, refusal of an unattached couple) and compares their answers with PUBLIC: no account, flow plan or
# Event is created (`get_choices(dry_run=True)` and `ExpressionPolicy.passes` save nothing).
# Prints `CAMPUS-GRID-OK`, or one `FINDING` per problem and exits 1. Ids and counts only, never a label.
import json
import sys
from types import SimpleNamespace

from authentik.core.models import Group, User
from authentik.policies.expression.models import ExpressionPolicy
from authentik.policies.types import PolicyRequest
from authentik.stages.prompt.models import Prompt
from django.test import RequestFactory

findings = []


def say(line):
    """A line the shell script reads: one atomic write (ak-shell.sh), never split by authentik's logger."""
    ak_marker(line)  # noqa: F821 - defined by run_ak_shell


def finding(text):
    findings.append(text)
    say(f"FINDING  {text}")


def brief(grid):
    """What a finding may say about a grid: how many campuses, formations and couples, never a name."""
    if not isinstance(grid, dict):
        return "no grid"
    campuses, formations = grid.get("campuses") or [], grid.get("formations") or []
    couples = sum(len(f.get("campuses") or []) for f in formations if isinstance(f, dict))
    return f"{len(campuses)} campus(es), {len(formations)} formation(s), {couples} couple(s)"


def probe_request(campus=None):
    """A request as the flow executor would hand the expressions: the campus of page one is in the session's plan."""
    request = RequestFactory().get("/")
    plan = SimpleNamespace(context={"prompt_data": {"campus": campus}})
    request.session = {"authentik/flows/plan": plan} if campus else {}
    request.user = User(username="canari-campus-grid-check")  # never saved
    return request


def offered(prompt_name, context, request):
    """The values a stored radio prompt offers, evaluated by authentik itself."""
    prompt = Prompt.objects.get(name=prompt_name)
    return [choice["value"] for choice in prompt.get_choices(context, request.user, request, dry_run=True)]


def accepts(policy, campus, formation):
    """Whether the stored policy accepts this couple on page two of the enrolment."""
    asked = PolicyRequest(User(username="canari-campus-grid-check"))  # never saved
    asked.http_request = probe_request(campus)
    asked.context = {"prompt_data": {"attributes": {"formation": formation}}}
    return policy.passes(asked).passing


def evaluate_enrolment(grid):
    """Production's answer to the three expressions, against what Canari publishes."""
    campuses = [c["slug"] for c in grid["campuses"]]
    got = offered("miconnect-enrollment-prompt-campus", {}, probe_request())
    if got != campuses:
        finding(f"the enrolment offers the campuses {got}, Canari publishes {campuses}")
    policy = ExpressionPolicy.objects.get(name="miconnect-enrollment-validate-couple")
    accepted = refused = 0
    for campus in campuses:
        attached = [f["slug"] for f in grid["formations"] if campus in f["campuses"]]
        # A campus with no attached formation offers the one explanatory choice, whose value is empty.
        got = offered("miconnect-enrollment-prompt-formation", {"campus": campus}, probe_request(campus))
        if got != (attached or [""]):
            finding(f"on {campus} the enrolment offers the formations {got}, Canari attaches {attached}")
        for formation in (f["slug"] for f in grid["formations"]):
            passed = accepts(policy, campus, formation)
            if passed != (formation in attached):
                finding(f"the enrolment {'accepts' if passed else 'refuses'} {formation} on {campus}, the grid says otherwise")
            elif passed:
                accepted += 1
            else:
                refused += 1
    if not findings:
        say(f"Enrolment expressions answer the grid: {len(campuses)} campus choice(s), {accepted} couple(s) accepted, {refused} refused")


public = json.loads(PUBLIC)  # noqa: F821 - prefixed by campus-grid-drift.sh
group = Group.objects.filter(name="canari-campus-grid").first()
if group is None:
    finding("the group canari-campus-grid does not exist: MiConnect has no place to hold the grid (blueprint 85-campus-grid.yaml not applied)")
else:
    stored = (group.attributes or {}).get("grid")
    if stored is None:
        finding(f"MiConnect holds NO grid, Canari publishes {brief(public)}: the enrolment offers nothing until Canari pushes it (restart social-service, or 'publish again' in the platform settings)")
    elif json.dumps(stored, sort_keys=True) != json.dumps(public, sort_keys=True):
        finding(f"MiConnect holds {brief(stored)} and Canari publishes {brief(public)}: the enrolment offers a stale grid (publish again in the platform settings)")
    else:
        say(f"MiConnect holds the grid Canari publishes ({brief(stored)})")
        try:
            evaluate_enrolment(public)
        except Exception as error:  # noqa: BLE001 - an expression that raises is the finding
            # authentik's wrappers print as "": the cause is `.exc` (a choice prompt) or `.src_exc` (a policy).
            cause = getattr(error, "exc", None) or getattr(error, "src_exc", None) or error
            finding(f"the enrolment expressions could not be evaluated ({type(cause).__name__}: {str(cause)[:200]})")

if findings:
    say(f"{len(findings)} finding(s)")
    sys.exit(1)
say("CAMPUS-GRID-OK")
