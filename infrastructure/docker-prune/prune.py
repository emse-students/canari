#!/usr/bin/env python3
"""One docker hygiene pass: reclaim what is regenerable, REPORT what is not.

WHY THIS EXISTS

Checked on 2026-08-27, the production host held 57 dangling images and 64 dangling volumes and the second host held 6
and 77, because **no prune runs at all** on either host. Neither is near its edge - that is exactly
why this is a slope to be measured rather than an incident to be cleared.

The shape here is the opposite of le-cercle's, and the difference decides what may be deleted. There,
the pipeline tags every build `le-cercle:<sha>`, a tag is never dangling, and the `docker image
prune -f` in its deploy reclaimed 0 B for months. Here CD pushes to ghcr and the compose files pull
`:latest`, so the image a deploy replaces LOSES its tag and becomes dangling - reclaimable by the
plainest possible prune, and reconstructible by the next `docker compose pull`.

WHAT THIS DELETES, AND WHY THE LIST IS AN ALLOWLIST

One thing by default, regenerable from the registry and CANARI'S OWN: dangling images carrying the
`org.opencontainers.image.source` label of this repository (a prune of dangling images, never `-a`,
`--filter label=...`) - an untagged layer set of ours no container runs. The docker daemon is
SHARED with other tenants, so nothing here reaches an image, a container or a cache it cannot
attribute to Canari (2026-12-03: a host-wide prune in the deploy took a co-tenant's whole rollback
set). The build cache is not pruned at all: Canari builds in CI, never on the host, and the builder
prune has no filter that names an owner.

A THIRD, OPT-IN KIND (`--remove-releases`): unused release images. Since 2026-10-06 production
deploys `v<version>`, so the image a deploy replaces KEEPS its tag, is not dangling, and no plain
prune reclaims it (eight images per stable). The allowlist is the NAME, not a flag: only
`ghcr.io/emse-students/canari/<repository>:v<semver>` is ever a candidate; `dev`, `latest`, an
untagged layer set and every other project's images are not matched at all. Of those, per
repository the newest `--keep` (default 3) STABLES and, ranked apart, the newest
`--keep-prereleases` (default 3) PRE-RELEASES are kept as the rollback margin - dev and production
share a daemon, so dev's alphas must never evict production's stables - and NEVER removed
whatever their rank: an image any container references (running OR stopped, by image id), an image a
compose file given with `--compose` names literally. Without `--remove-releases` the plan is only
recorded in the ledger line; with `--dry-run` it is printed and nothing is removed.

**It never deletes a volume, and never removes a container.** A dangling volume may be the orphan of
a removed container or may be data whose container is simply not running, and `docker volume prune`
cannot tell those apart - neither can a name. An exited container is often the only surviving record
of what a volume belonged to, so removing it turns a decidable question into an undecidable one.

WHAT IT REPORTS INSTEAD, AND THE EVIDENCE IT CARRIES

Every dangling volume is written to the ledger with the one discriminator that separates the two
causes a human otherwise has to guess between: the `com.docker.compose.project` label, and whether
that project still has ANY container on this host.

  - a project label whose project has no container  -> a dead stack; the volume is its data, and
    deleting it is a decision with an owner, not a prune flag;
  - a project label whose project IS live           -> merely unmounted, USUALLY. Not a proof: the
    label names the project, never the declaration, so a service deleted from a live project's
    compose leaves its volume looking owned. `declared_as` is the name to grep the compose for;
  - no label at all                                 -> an anonymous volume an image declared, whose
    container is gone; nothing names it and nothing will.

Exited containers are listed for the same reason: they are what a dead stack's volumes point back to.

THIS REPOSITORY IS PUBLIC. The ledger carries names, sizes, labels and timestamps - never the
contents of a mount, never an environment value.

Usage:   ./prune.py            (reclaims, appends one ledger line, prints nothing on success)
         ./prune.py --dry-run  (censuses and prints the line, deletes nothing)
         ./prune.py --remove-releases [--keep N] [--keep-prereleases M] [--compose FILE ...]
                               (also removes the unused release images the plan lists)
Install: see README.md
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import socket
import subprocess
import sys
from datetime import datetime, timezone

# One line a day is 365 a year. The cap lives here, where the writing happens, rather than in a
# logrotate rule somebody has to find.
MAX_LINES = 800

# Below this the slope has stopped being a slope. Printing is what cron captures into the log.
FREE_PCT_ALERT = 15

LEDGER_DIR = os.environ.get("CANARI_PRUNE_DIR", "/home/canari/docker-prune")
LEDGER = os.path.join(LEDGER_DIR, "passes.ndjson")

# The image prune ends on this line, and prints it even when it freed nothing. A run that does NOT
# print it is a shape change to be recorded, not a zero.
RECLAIMED_RE = re.compile(r"Total reclaimed space:\s*(.+)$", re.MULTILINE)

_UNITS = {"b": 1, "kb": 10**3, "mb": 10**6, "gb": 10**9, "tb": 10**12}

# Docker's Go templates need a literal tab between fields; a space would be ambiguous with a name.
_TAB = "\t"

# The one label that says who owns a volume. Read through `docker inspect`, never through
# `docker ps --format`: docker 29 turned `.Labels` there into a comma-joined STRING, so the
# `index .Labels` that works on 28 fails outright on 29 - and the two hosts run one each.
PROJECT_LABEL = "com.docker.compose.project"

# The volume's name INSIDE that project, which is what a reader greps for in the compose file.
# It is recorded because `project_is_live` alone answers a narrower question than it looks like:
# it says the project has containers, NEVER that the compose still declares this volume. The three
# `infrastructure_{kafka,zookeeper}_*` volumes were the worked example - labelled with a live
# project long after the services that mounted them were deleted from `docker-compose.prod.yml`.
VOLUME_LABEL = "com.docker.compose.volume"

# The ONLY images the release removal may ever touch: this registry prefix plus a `v<semver>` tag.
# A pattern match rather than a "not dev" test, so a new kind of tag is out of scope until somebody
# writes it in here.
RELEASE_PREFIX = "ghcr.io/emse-students/canari/"
RELEASE_TAG_RE = re.compile(r"v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?")
# The label `docker/metadata-action` stamps on every image the release build pushes: the allowlist of
# the prune of dangling images, so a co-tenant's dangling layer is never matched.
CANARI_IMAGE_SOURCE = "https://github.com/emse-students/canari"
# Newest releases kept per repository, the rollback margin.
DEFAULT_KEEP = 3
# Newest pre-releases kept per repository, ranked APART from the stables. Both numbers are the
# deploy's too (infrastructure/lib/canari-housekeeping.sh; canari-housekeeping.test.sh compares them).
DEFAULT_KEEP_PRERELEASES = 3

# A Go template indexing a label map that has no such key prints this, not an empty string.
_NO_VALUE = "<no value>"


def docker(*args: str) -> str:
    """Run one docker command and return its stdout. Raises on a non-zero exit."""
    proc = subprocess.run(
        ["docker", *args], capture_output=True, text=True, check=False, timeout=600
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"docker {' '.join(args)} exited {proc.returncode}: {proc.stderr.strip()}"
        )
    return proc.stdout


def parse_size(text: str) -> int | None:
    """Turn docker's human size ("1.159GB", "0B") into bytes. None when it is not one."""
    match = re.fullmatch(r"\s*([0-9.]+)\s*([KMGT]?B)\s*", text, re.IGNORECASE)
    if match is None:
        return None
    return int(float(match.group(1)) * _UNITS[match.group(2).lower()])


def reclaim(kind: str, dry_run: bool) -> dict:
    """Prune Canari's own dangling images. `kind` must be "image" - the allowlist is this check,
    and the label filter is the other half: nothing a co-tenant owns carries it."""
    if kind != "image":
        raise ValueError(f"refusing to prune {kind!r}: only Canari's own dangling images are pruned")
    if dry_run:
        return {"kind": kind, "skipped": "dry-run"}
    output = docker(
        "image", "prune", "-f", "--filter", f"label=org.opencontainers.image.source={CANARI_IMAGE_SOURCE}"
    )
    match = RECLAIMED_RE.search(output)
    if match is None:
        # The command succeeded and said nothing this parser understands. That is a change in
        # docker's output shape, and silence about it would make every later ledger line unreadable.
        return {"kind": kind, "bytes": None, "raw": output.strip()[-200:]}
    return {"kind": kind, "bytes": parse_size(match.group(1)), "human": match.group(1).strip()}


def release_sort_key(tag: str) -> tuple:
    """Semver order for a `v...` tag: a pre-release sorts BELOW the stable of its version.

    Pre-release identifiers compare numerically when numeric, as text otherwise, per semver.
    """
    match = RELEASE_TAG_RE.fullmatch(tag)
    if match is None:
        raise ValueError(f"not a release tag: {tag!r}")
    major, minor, patch = (int(match.group(i)) for i in (1, 2, 3))
    pre = match.group(4)
    if pre is None:
        return (major, minor, patch, 1, ())
    parts = tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in pre.split("."))
    return (major, minor, patch, 0, parts)


def plan_release_removal(
    images: list[dict],
    referenced_ids: set[str],
    compose_refs: set[str],
    keep: int,
    keep_prereleases: int | None = None,
) -> dict:
    """Decide, per image, what a release removal would do. PURE: it touches no docker.

    `images` rows are `{"id", "repository", "tag"}`. Only `RELEASE_PREFIX` repositories with a
    `RELEASE_TAG_RE` tag are candidates; everything else is not even listed. Returns
    `{"keep": [...], "remove": [...]}`, each kept entry `{"ref", "id", "reason"}`.
    A protected image id protects EVERY tag on it, since removing one tag of a shared id would
    not free the layers and removing the last would pull the image from under the container.
    Stables and pre-releases of a repository are ranked APART: `keep` stables and
    `keep_prereleases` (default: `keep`) pre-releases, so a run of dev alphas newer than
    production's stable never evicts the stable rollbacks.
    """
    keep_pre = keep if keep_prereleases is None else keep_prereleases
    if keep < 1 or keep_pre < 1:
        raise ValueError("keep must be at least 1: removing every release leaves no rollback")
    protected_ids = set(referenced_ids)
    by_repo: dict[str, list[dict]] = {}
    for row in images:
        repo, tag = row["repository"], row["tag"]
        if not repo.startswith(RELEASE_PREFIX) or RELEASE_TAG_RE.fullmatch(tag) is None:
            continue
        is_pre = RELEASE_TAG_RE.fullmatch(tag).group(4) is not None
        by_repo.setdefault((repo, is_pre), []).append(row)
    kept, removed = [], []
    for repo, is_pre in sorted(by_repo):
        ranked = sorted(
            by_repo[(repo, is_pre)], key=lambda r: release_sort_key(r["tag"]), reverse=True
        )
        limit = keep_pre if is_pre else keep
        for rank, row in enumerate(ranked):
            ref = f"{row['repository']}:{row['tag']}"
            if rank < limit:
                reason = f"newest {limit} {'pre-releases' if is_pre else 'stables'}"
            elif row["id"] in protected_ids:
                reason = "referenced by a container"
            elif ref in compose_refs:
                reason = "named by a compose file"
            else:
                removed.append({"ref": ref, "id": row["id"]})
                continue
            kept.append({"ref": ref, "id": row["id"], "reason": reason})
    return {"keep": kept, "remove": removed}


def compose_image_refs(paths: list[str]) -> set[str]:
    """Every literal `RELEASE_PREFIX...:tag` a compose file names. An unreadable file RAISES:
    a guard that silently sees less protects less."""
    pattern = re.compile(re.escape(RELEASE_PREFIX) + r"[A-Za-z0-9_./-]+:[A-Za-z0-9_.-]+")
    refs: set[str] = set()
    for path in paths:
        with open(path, encoding="utf-8") as handle:
            refs.update(pattern.findall(handle.read()))
    return refs


def local_images() -> list[dict]:
    """Every tagged local image as `{"id", "repository", "tag"}` (untagged rows are skipped)."""
    template = _TAB.join(["{{.ID}}", "{{.Repository}}", "{{.Tag}}"])
    rows = []
    for line in docker("image", "ls", "--no-trunc", "--format", template).splitlines():
        fields = line.split(_TAB)
        if len(fields) == 3 and fields[1] != "<none>" and fields[2] != "<none>":
            rows.append({"id": fields[0], "repository": fields[1], "tag": fields[2]})
    return rows


def referenced_image_ids() -> set[str]:
    """Image ids used by ANY container, running or stopped - a stopped one is a restart waiting."""
    ids = [line.strip() for line in docker("ps", "-a", "-q").splitlines() if line.strip()]
    return {row[0].strip() for row in inspect(["container"], ids, "{{.Image}}") if row[0].strip()}


def remove_releases(plan: dict, apply: bool) -> list[dict]:
    """Remove the planned refs by NAME, never by id and never with `-f`: docker itself then
    refuses an image a container still uses, a second guard behind the plan's own."""
    results = []
    for entry in plan["remove"]:
        if not apply:
            results.append({"ref": entry["ref"], "skipped": "not applied"})
            continue
        try:
            docker("image", "rm", entry["ref"])
            results.append({"ref": entry["ref"], "removed": True})
        except RuntimeError as error:
            # One refusal must not hide the rest of the batch, and must be visible in the ledger.
            results.append({"ref": entry["ref"], "removed": False, "error": str(error)[-200:]})
    return results


def volume_sizes() -> dict[str, int | None]:
    """Map volume name -> size in bytes, from the one command that actually computes it."""
    raw = docker("system", "df", "-v", "--format", "{{json .Volumes}}")
    return {entry["Name"]: parse_size(entry.get("Size", "")) for entry in json.loads(raw)}


def clean(field: str) -> str:
    """One inspect field, with the template's own "no such key" spelling read as absent."""
    value = field.strip().lstrip("/")
    return "" if value == _NO_VALUE else value


def inspect(kind: list[str], names: list[str], template: str) -> list[list[str]]:
    """Inspect a batch of objects with one tab-separated template, as rows of fields."""
    if not names:
        return []
    output = docker(*kind, "inspect", "--format", template, *names)
    return [line.split(_TAB) for line in output.splitlines() if line.strip()]


def live_projects() -> set[str]:
    """The compose projects that have at least one container on this host right now."""
    ids = [line.strip() for line in docker("ps", "-q").splitlines() if line.strip()]
    rows = inspect(["container"], ids, '{{index .Config.Labels "' + PROJECT_LABEL + '"}}')
    return {clean(row[0]) for row in rows if clean(row[0])}


def dangling_volumes(sizes: dict[str, int | None], live: set[str]) -> list[dict]:
    """Every volume no container references, each carrying the label that decides its owner."""
    names = [
        line.strip()
        for line in docker("volume", "ls", "-f", "dangling=true", "--format", "{{.Name}}").splitlines()
        if line.strip()
    ]
    template = _TAB.join(
        [
            "{{.Name}}",
            '{{index .Labels "' + PROJECT_LABEL + '"}}',
            '{{index .Labels "' + VOLUME_LABEL + '"}}',
            "{{.CreatedAt}}",
        ]
    )
    volumes = []
    for row in inspect(["volume"], names, template):
        name, project, declared, created = (row + ["", "", "", ""])[:4]
        project = clean(project)
        volumes.append(
            {
                "name": clean(name),
                "created": created.strip(),
                "bytes": sizes.get(clean(name)),
                "project": project or None,
                "declared_as": clean(declared) or None,
                # The discriminator, and it is narrower than it reads. True: the project still has
                # containers - which does NOT mean its compose still declares `declared_as`.
                # False: a DEAD stack's data. None: anonymous, named by nothing and never reclaimed.
                "project_is_live": (project in live) if project else None,
            }
        )
    return volumes


def exited_containers() -> list[dict]:
    """What a dead stack's volumes point back to - which is why this never removes them."""
    ids = [
        line.strip()
        for line in docker("ps", "-a", "-f", "status=exited", "-q").splitlines()
        if line.strip()
    ]
    template = _TAB.join(
        [
            "{{.Name}}",
            "{{.Config.Image}}",
            "{{.State.FinishedAt}}",
            '{{index .Config.Labels "' + PROJECT_LABEL + '"}}',
        ]
    )
    containers = []
    for row in inspect(["container"], ids, template):
        name, image, finished, project = (row + ["", "", "", ""])[:4]
        containers.append(
            {
                "name": clean(name),
                "image": image.strip(),
                "finished_at": finished.strip(),
                "project": clean(project) or None,
            }
        )
    return containers


def disk() -> dict:
    """Free space on the filesystem holding docker's own tree - the number this entry is about."""
    usage = shutil.disk_usage("/var/lib/docker")
    return {
        "total_bytes": usage.total,
        "free_bytes": usage.free,
        "free_pct": round(usage.free * 100 / usage.total, 1),
    }


def append(line: dict) -> None:
    """Append one ledger line, then trim to MAX_LINES. The cap is enforced by the writer."""
    os.makedirs(LEDGER_DIR, exist_ok=True)
    with open(LEDGER, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(line, separators=(",", ":")) + "\n")
    with open(LEDGER, encoding="utf-8") as handle:
        lines = handle.readlines()
    if len(lines) > MAX_LINES:
        with open(LEDGER, "w", encoding="utf-8") as handle:
            handle.writelines(lines[-MAX_LINES:])


def main() -> int:
    parser = argparse.ArgumentParser(description="Reclaim Canari's own dangling images.")
    parser.add_argument("--dry-run", action="store_true", help="census and print, delete nothing")
    parser.add_argument(
        "--remove-releases",
        action="store_true",
        help="also remove unused v* release images beyond the newest --keep stables and "
        "--keep-prereleases pre-releases per repository",
    )
    parser.add_argument("--keep", type=int, default=DEFAULT_KEEP, help="stables kept per repository")
    parser.add_argument(
        "--keep-prereleases",
        type=int,
        default=DEFAULT_KEEP_PRERELEASES,
        help="pre-releases kept per repository, ranked apart from the stables",
    )
    parser.add_argument(
        "--compose", nargs="*", default=[], help="compose files whose literal image refs are kept"
    )
    args = parser.parse_args()

    try:
        before = disk()
        reclaimed = [reclaim("image", args.dry_run)]
        after = disk()
        live = live_projects()
        release_plan = plan_release_removal(
            local_images(), referenced_image_ids(), compose_image_refs(args.compose), args.keep,
            args.keep_prereleases
        )
        release_removal = remove_releases(release_plan, args.remove_releases and not args.dry_run)
        line = {
            "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "host": socket.gethostname(),
            "dry_run": args.dry_run,
            "disk_before": before,
            "disk_after": after,
            "reclaimed": reclaimed,
            "release_images": {"plan": release_plan, "removal": release_removal},
            "dangling_volumes": dangling_volumes(volume_sizes(), live),
            "exited_containers": exited_containers(),
        }
    except Exception as error:  # noqa: BLE001 - a swallowed pass leaves nothing behind at all
        # This runs from cron, so printing IS the report: a silent failure looks like a clean pass.
        print(f"docker-prune FAILED: {type(error).__name__}: {error}", file=sys.stderr)
        return 1

    if args.dry_run:
        print(json.dumps(line, indent=2))
        return 0

    append(line)
    if line["disk_after"]["free_pct"] < FREE_PCT_ALERT:
        print(
            f"docker-prune ALERT: {line['disk_after']['free_pct']}% free on /var/lib/docker after "
            f"reclaiming - the dangling volumes in {LEDGER} are the next question"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
