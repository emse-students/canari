"""Pins, on a real authentik, the two end-session behaviours a passing-computer sign-out stands on.

Canari's passing leave (frontend/src/lib/stores/passingLeave.ts, docs/wiki/visitor-sign-in.md) sends
the document to `<issuer>end-session/` with the id_token the sign-in kept as `id_token_hint`, a return
to `/login` and a `state`, and reads the state on its return as the proof MiConnect's leg ran. Hours
may pass between the sign-in and that leave, so:

  a. an EXPIRED hint is accepted, and the return address carries `state=<value>` (authentik 2026.8
     decodes the hint with `verify_exp: False` and appends the state) - if either changes, every
     passing leave stops coming back and falls to its no-return path;
  b. a hint with a bad signature is refused (the leave then never comes back, which the client ends
     through its no-return path at the next load - this pins the refusal it relies on);
  c. that no-return path, the `canari-passing-leave` flow, ends the authentik session AND sends the
     browser on to the school CAS's logout with no interactive stage, signed in or not - if a stage
     ever asks something there, a passing leave stops on it and the CAS stays signed in;
  c2. the same for an Alumni sign-in, `canari-passing-leave-alumni`: it ends on Alumnforce's single
     logout instead of the CAS's (the leave picks one by the source of the sign-in);
  d. that flow is NOT the brand's logout: `/flows/-/default/invalidation/` (/if/user/'s "Sign out", any
     application sending its people there) still resolves to `default-invalidation-flow`. With no
     brand flow, authentik takes the first invalidation flow by slug, which would be ours - and would
     sign every MiConnect user out of the school CAS (70-brand.yaml names it for that reason).

Run through `ak shell` by test-blueprints.sh after the blueprints apply (and by hand on any disposable
instance, NEVER on production: it creates a user and a token). Prints `END-SESSION-OK` when every
assertion held and raises otherwise. Every Canari application is probed.
"""
import json
from datetime import timedelta
from secrets import token_urlsafe

from django.test import Client, RequestFactory
from django.utils import timezone

from authentik.core.models import Application, User
from authentik.providers.oauth2.errors import TokenError
from authentik.providers.oauth2.id_token import IDToken
from authentik.providers.oauth2.models import OAuth2Provider, RefreshToken
from authentik.providers.oauth2.views.end_session import EndSessionView
from authentik.stages.password.models import PasswordDevice

USERNAME = "end-session-probe"
CANARI_SLUGS = ["canari", "canari-dev", "canari-local"]
STATE = "passing-leave-probe"
PASSING_LEAVE_FLOW = "canari-passing-leave"
CAS_LOGOUT = "https://cas.emse.fr/cas/logout"
ALUMNI_LEAVE_FLOW = "canari-passing-leave-alumni"
ALUMNI_SLO = "https://mines-saint-etienne.org/sso/saml/sloservice"


def run_passing_leave_flow(client, slug=PASSING_LEAVE_FLOW):
    """Drives the flow as its interface does (the executor API, redirects followed); the last answer."""
    answer = client.get(f"/api/v3/flows/executor/{slug}/?query=", follow=True)
    assert answer.status_code == 200, f"the flow executor answered {answer.status_code}"
    return answer.json()


def executor_step(client, slug, payload):
    """One answer of a flow's executor API, its internal redirects followed."""
    url = f"/api/v3/flows/executor/{slug}/?query="
    answer = client.post(url, data=json.dumps(payload), content_type="application/json")
    # The executor answers a stage it accepted with a redirect to itself (the next challenge); a
    # bounded walk, since Django's own `follow` reads that as a cycle.
    for _ in range(10):
        if answer.status_code not in (301, 302):
            break
        answer = client.get(answer["Location"])
    assert answer.status_code == 200, f"{slug} answered {answer.status_code}"
    return answer.json()


def signed_in_client(user, password):
    """A client signed in as `user` through `password-login`: a REAL login, which the API recognises
    (a `force_login` session is not one authentik's API accepts)."""
    client = Client(HTTP_HOST="localhost")
    client.get("/api/v3/flows/executor/password-login/?query=", follow=True)
    step = executor_step(client, "password-login", {"component": "ak-stage-identification", "uid_field": user.username})
    if step.get("component") == "ak-stage-password":
        executor_step(client, "password-login", {"component": "ak-stage-password", "password": password})
    return client


def signed_in_user(client):
    """Who authentik's API says this client is signed in as, or None - asked, never read off the session."""
    answer = client.get("/api/v3/core/users/me/")
    if answer.status_code != 200:
        return None
    return answer.json().get("user", {}).get("username")


def validated(slug, params):
    """Runs the view's own validation on a GET as the browser sends it; returns the accepted return."""
    request = RequestFactory().get(f"/application/o/{slug}/end-session/", params, HTTP_HOST="localhost")
    view = EndSessionView()
    view.setup(request, application_slug=slug)
    view.resolve_provider_application()
    view.validate()
    return view.post_logout_redirect_uri


user, _ = User.objects.get_or_create(username=USERNAME, defaults={"name": "End-session probe"})
probed = 0
try:
    for slug in CANARI_SLUGS:
        application = Application.objects.filter(slug=slug).first()
        if application is None:
            continue
        provider = OAuth2Provider.objects.get(pk=application.provider_id)
        logout = [uri.url for uri in provider.post_logout_redirect_uris if uri.url.endswith("/login")]
        assert logout, f"{slug}: no /login logout redirect URI"
        now = timezone.now()
        token = RefreshToken(
            user=user, provider=provider, scope=["openid"], expires=now + timedelta(hours=1), auth_time=now
        )
        id_token = IDToken.new(provider, token, RequestFactory().get("/", HTTP_HOST="localhost"))
        # Expired a day ago: the shape of a hint read at the next opening of the site.
        id_token.exp = int((now - timedelta(days=1)).timestamp())
        hint = id_token.to_jwt(provider)

        # a. Expired hint accepted, state appended.
        back = validated(slug, {"id_token_hint": hint, "post_logout_redirect_uri": logout[0], "state": STATE})
        assert back == f"{logout[0]}?state={STATE}", f"{slug}: the return is {back!r}"
        print(f"  {slug}: expired hint accepted, return {back}")

        # b. A bad signature refused.
        head, body, _sig = hint.split(".")
        forged = f"{head}.{body}.AAAA"
        try:
            validated(slug, {"id_token_hint": forged, "post_logout_redirect_uri": logout[0], "state": STATE})
        except TokenError as exc:
            print(f"  {slug}: forged hint refused ({exc.error})")
        else:
            raise AssertionError(f"{slug}: a hint with a bad signature was accepted")
        probed += 1
    assert probed > 0, "no Canari application on this instance - the guard would be vacuous"

    # c. The no-return path ends both providers, with nothing to answer on the way.
    password = token_urlsafe(24)
    PasswordDevice.set_password(user, password)
    user.save()
    signed_in = signed_in_client(user, password)
    assert signed_in_user(signed_in) == USERNAME, "the probe could not sign in"
    challenge = run_passing_leave_flow(signed_in)
    assert challenge.get("component") == "xak-flow-redirect", f"an interactive stage: {challenge!r}"
    assert challenge.get("to") == CAS_LOGOUT, f"the flow goes to {challenge.get('to')!r}"
    assert signed_in_user(signed_in) is None, "the authentik session survived the flow"
    print(f"  {PASSING_LEAVE_FLOW}: signed out, then on to {CAS_LOGOUT}")
    anonymous = run_passing_leave_flow(Client(HTTP_HOST="localhost"))
    assert anonymous.get("component") == "xak-flow-redirect", f"anonymous: {anonymous!r}"
    assert anonymous.get("to") == CAS_LOGOUT, f"anonymous: the flow goes to {anonymous.get('to')!r}"
    print(f"  {PASSING_LEAVE_FLOW}: with no session, still on to {CAS_LOGOUT}")

    # c2. The Alumni sign-in's no-return path: the same, ending on Alumnforce's single logout.
    alumni_client = signed_in_client(user, password)
    assert signed_in_user(alumni_client) == USERNAME, "the probe could not sign in (Alumni flow)"
    challenge = run_passing_leave_flow(alumni_client, ALUMNI_LEAVE_FLOW)
    assert challenge.get("component") == "xak-flow-redirect", f"an interactive stage: {challenge!r}"
    assert challenge.get("to") == ALUMNI_SLO, f"the Alumni flow goes to {challenge.get('to')!r}"
    assert signed_in_user(alumni_client) is None, "the authentik session survived the Alumni flow"
    print(f"  {ALUMNI_LEAVE_FLOW}: signed out, then on to {ALUMNI_SLO}")

    # d. The brand's logout is still authentik's own, for a person signed in and for nobody.
    for label, client in (
        ("signed in", signed_in_client(user, password)),
        ("anonymous", Client(HTTP_HOST="localhost")),
    ):
        answer = client.get("/flows/-/default/invalidation/")
        target = answer.get("Location", "")
        assert answer.status_code == 302 and "/if/flow/default-invalidation-flow/" in target, (
            f"{label}: the brand's logout resolves to {answer.status_code} {target!r}"
        )
        print(f"  brand logout ({label}): default-invalidation-flow")
finally:
    user.delete()

ak_marker("END-SESSION-OK")
