# THE UNUSED DOCKER CONNECTION IS RETIRED, THE USED ONE IS KEPT (2026-12-28). Run by test-blueprints.sh
# through `ak shell` around a THIRD apply, with a first line `MODE = "plant"`, `"check"` or `"clean"`
# prepended.
#
# Production kept a "Local Docker connection" after the socket left the worker, and its monitor failed
# every few minutes. apply-blueprints.py (`retire_unused_docker_connections`) deletes a connection no
# outpost references and keeps one an outpost uses. A fresh instance has none (no socket), so `plant`
# makes one of each; `check` proves the apply took only the unused one; `clean` removes what is left.
#
# Prints DOCKER-PLANTED / DOCKER-RETIRED / DOCKER-CLEAN, or raises.
from django.db import transaction
from django.db.utils import OperationalError
from psycopg.errors import DeadlockDetected

from authentik.outposts.models import DockerServiceConnection, Outpost, OutpostType

MODE = globals().get("MODE")
assert MODE in ("plant", "check", "clean"), f"MODE must be plant, check or clean, not {MODE!r}"
UNUSED, USED, OUTPOST = "rig-docker-unused", "rig-docker-used", "rig-docker-outpost"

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
else:
    # The deletes cascade to authentik_tasks_task rows the worker is running (outpost_controller,
    # queued by `plant`), in a lock order this shell cannot choose: CI run 52322888704 lost one to
    # a Postgres deadlock. ONE typed retry of the whole atomic delete, as in apply-blueprints.py;
    # a second deadlock fails the step.
    def remove():
        with transaction.atomic():
            Outpost.objects.filter(name=OUTPOST).delete()
            DockerServiceConnection.objects.filter(name__in=[UNUSED, USED]).delete()

    try:
        remove()
    except OperationalError as exc:
        if not isinstance(exc.__cause__, DeadlockDetected):
            raise
        print("[docker-connection-rig] WARN deadlock with the worker, retrying the clean-up once", flush=True)
        remove()
    left = DockerServiceConnection.objects.count()
    assert left == 0, f"{left} Docker connection(s) left after the clean-up"
    ak_marker("DOCKER-CLEAN")
