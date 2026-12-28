# THE UNUSED DOCKER CONNECTION IS RETIRED, THE USED ONE IS KEPT (2026-12-28). Run by test-blueprints.sh
# through `ak shell` around a THIRD apply, with a first line `MODE = "plant"`, `"check"` or `"clean"`
# prepended.
#
# Production kept a "Local Docker connection" after the socket left the worker, and its monitor failed
# every few minutes. apply-blueprints.py (`retire_unused_docker_connections`) deletes a connection no
# outpost references and keeps one an outpost uses. A fresh instance has none (no socket), so `plant`
# makes one of each; `check` proves the apply took only the unused one; `clean` removes what is left.
#
# `drain` waits until the worker has nothing queued or running for the planted objects: planting queues
# outpost_controller and friends, and a delete that cascades into task rows the worker is still
# running is a Postgres deadlock (CI run 52322888704). The wait is on that STATE, polled a bounded
# number of times, never a bare sleep; it fails naming the tasks if they never settle.
#
# Prints DOCKER-PLANTED / DOCKER-DRAINED / DOCKER-RETIRED / DOCKER-CLEAN, or raises.
import time

from authentik.outposts.models import DockerServiceConnection, Outpost, OutpostType
from authentik.tasks.models import Task

MODE = globals().get("MODE")
assert MODE in ("plant", "drain", "check", "clean"), f"MODE must be plant, drain, check or clean, not {MODE!r}"
UNUSED, USED, OUTPOST = "rig-docker-unused", "rig-docker-used", "rig-docker-outpost"

DRAIN_POLLS, DRAIN_POLL_SECONDS = 60, 1
SETTLED = ("done", "rejected")


def pending_tasks():
    """The tasks still queued or running for the planted outpost and connections."""
    pks = [o.pk for o in Outpost.objects.filter(name=OUTPOST)] + [c.pk for c in DockerServiceConnection.objects.filter(name__in=[UNUSED, USED])]
    ids = {str(pk) for pk in pks} | {getattr(pk, "hex", str(pk)) for pk in pks}
    return list(Task.objects.filter(rel_obj_id__in=ids).exclude(state__in=SETTLED).values_list("actor_name", "state"))


def drain():
    for attempt in range(1, DRAIN_POLLS + 1):
        pending = pending_tasks()
        print(f"[docker-connection-rig] drain poll {attempt}/{DRAIN_POLLS}: {len(pending)} task(s) not settled", flush=True)
        if not pending:
            return
        time.sleep(DRAIN_POLL_SECONDS)
    raise AssertionError(f"the worker still holds task(s) for the planted objects after {DRAIN_POLLS} polls: {pending}")


if MODE == "plant":
    DockerServiceConnection.objects.create(name=UNUSED, url="unix://var/run/docker.sock", local=True)
    used = DockerServiceConnection.objects.create(name=USED, url="unix://var/run/docker.sock", local=True)
    Outpost.objects.create(name=OUTPOST, type=OutpostType.PROXY, service_connection=used)
    ak_marker("DOCKER-PLANTED")
elif MODE == "check":
    assert not DockerServiceConnection.objects.filter(name=UNUSED).exists(), "the unused Docker connection survived the apply"
    assert DockerServiceConnection.objects.filter(name=USED).exists(), "the apply deleted a Docker connection an outpost uses"
    outpost = Outpost.objects.get(name=OUTPOST)
    assert outpost.service_connection is not None and outpost.service_connection.name == USED, "the outpost lost its connection"
    ak_marker("DOCKER-RETIRED")
elif MODE == "drain":
    drain()
    ak_marker("DOCKER-DRAINED")
else:
    drain()
    Outpost.objects.filter(name=OUTPOST).delete()
    DockerServiceConnection.objects.filter(name__in=[UNUSED, USED]).delete()
    left = DockerServiceConnection.objects.count()
    assert left == 0, f"{left} Docker connection(s) left after the clean-up"
    ak_marker("DOCKER-CLEAN")
