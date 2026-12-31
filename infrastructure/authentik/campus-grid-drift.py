# DOES MICONNECT HOLD THE GRID CANARI PUBLISHES? (WP-D1b) Run by campus-grid-drift.sh in the worker's `ak shell`.
# Read-only. PUBLIC is the body of Canari's `GET /api/public/campus-grid` (prefixed by the shell script, base64
# decoded); the stored copy is the `grid` attribute of the group `canari-campus-grid`, which Canari writes on
# every admin change and at its start-up (85-campus-grid.yaml). The enrolment offers the STORED copy, so a
# difference is a sign-up page that offers what the platform settings no longer say.
# Prints `CAMPUS-GRID-OK`, or one `FINDING` per problem and exits 1. Ids and counts only, never a label.
import json
import sys

from authentik.core.models import Group

findings = []


def finding(text):
    findings.append(text)
    print(f"FINDING  {text}", flush=True)


def brief(grid):
    """What a finding may say about a grid: how many campuses, formations and couples, never a name."""
    if not isinstance(grid, dict):
        return "no grid"
    campuses, formations = grid.get("campuses") or [], grid.get("formations") or []
    couples = sum(len(f.get("campuses") or []) for f in formations if isinstance(f, dict))
    return f"{len(campuses)} campus(es), {len(formations)} formation(s), {couples} couple(s)"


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
        print(f"MiConnect holds the grid Canari publishes ({brief(stored)})", flush=True)

if findings:
    print(f"{len(findings)} finding(s)", flush=True)
    sys.exit(1)
print("CAMPUS-GRID-OK", flush=True)
