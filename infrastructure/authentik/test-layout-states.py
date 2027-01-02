"""Prints the browser states the layout check visits: one signed-in (or half signed-in) session per stage.

Run through `ak shell` by check-layout.sh against a DISPOSABLE instance (test-blueprints.sh), never against
a real one: it creates probe accounts. A browser cannot reach the stages behind a sign-in without an
account, so each state is made here with authentik's own test client, through the real flow executor where
a stage follows another, and handed to the browser as the session cookie that client ended with.

One line per state on stdout: `LAYOUT-STATE <name> <path> <session cookie, or ->`, then `LAYOUT-STATES-OK`.
"""
import json
import os
from urllib.parse import urlencode

from django.conf import settings
from django.contrib.auth.models import AnonymousUser
from django.test import Client, RequestFactory

from authentik.core.models import Group, User
from authentik.core.sources.stage import PLAN_CONTEXT_SOURCES_CONNECTION
from authentik.flows.models import Flow
from authentik.flows.planner import PLAN_CONTEXT_SOURCE, PLAN_CONTEXT_SSO, FlowPlanner
from authentik.flows.views.executor import SESSION_KEY_PLAN
from authentik.providers.oauth2.models import OAuth2Provider
from authentik.root.middleware import SessionMiddleware
from authentik.sources.oauth.models import OAuthSource, UserOAuthSourceConnection
from authentik.stages.authenticator_totp.models import TOTPDevice
from authentik.stages.password import BACKEND_INBUILT
from authentik.stages.password.models import PasswordDevice
from authentik.stages.password.stage import PLAN_CONTEXT_AUTHENTICATION_BACKEND
from authentik.stages.prompt.models import Prompt
from authentik.stages.prompt.stage import PLAN_CONTEXT_PROMPT
from authentik.stages.user_write.stage import PLAN_CONTEXT_USER_PATH

PASSWORD = "layout-probe-password-1"
PREFIX = "layout-probe-"
COOKIE = settings.SESSION_COOKIE_NAME


def emit(name, path, client=None):
    cookie = client.cookies[COOKIE].value if client is not None else "-"
    os.write(1, f"LAYOUT-STATE {name} {path} {cookie}\n".encode())


def make_user(name, terms=True, totp=False):
    """A probe account; `terms=False` leaves it owing the terms of use."""
    user = User.objects.create(username=f"{PREFIX}{name}", name="Layout Probe")
    PasswordDevice.set_password(user, PASSWORD)
    user.attributes["profile"] = {"version": 1, "firstName": "Layout", "lastName": "Probe", "cursus": [], "posts": []}
    if terms:
        user.attributes["cgu_version"] = Prompt.objects.get(name="miconnect-consent-prompt-version").initial_value
    user.save()
    if totp:
        TOTPDevice.objects.create(user=user, name="layout-probe", confirmed=True)
    return user


def signed_in(user):
    client = Client(HTTP_HOST="localhost")
    client.force_login(user)
    client.cookies[COOKIE] = SessionMiddleware.encode_session(client.session.session_key, user)
    return client


def half_way(slug, username, password):
    """A sign-in stopped before the password (password None) or after it, as the browser would resume it."""
    client = Client(HTTP_HOST="localhost", REMOTE_ADDR="198.51.100.9")
    url = f"/api/v3/flows/executor/{slug}/?query="

    def post(payload):
        response = client.post(url, data=json.dumps(payload), content_type="application/json")
        for _ in range(5):
            if response.status_code not in (301, 302):
                break
            response = client.get(response["Location"])
        return response.json() if response.content else {}

    client.get(url)
    challenge = post({"component": "ak-stage-identification", "uid_field": username})
    if password is not None:
        challenge = post({"component": "ak-stage-password", "password": password})
    return client, challenge.get("component")


def first_sign_in():
    """The enrolment flow as the school's CAS leaves it after a first sign-in: the plan seeded the way
    SourceFlowManager seeds it (see test-enrollment-flow.py), so the first page is what a newcomer sees."""
    source = OAuthSource.objects.get(slug="cas-emse")
    client = Client(HTTP_HOST="localhost")
    request = RequestFactory().get("/")
    request.user = AnonymousUser()
    request.session = client.session
    plan = FlowPlanner(Flow.objects.get(slug="miconnect-enrollment")).plan(request, {
        PLAN_CONTEXT_USER_PATH: "users",
        PLAN_CONTEXT_AUTHENTICATION_BACKEND: BACKEND_INBUILT,
        PLAN_CONTEXT_SSO: True,
        PLAN_CONTEXT_PROMPT: {"username": f"{PREFIX}new", "name": "Layout Probe"},
        PLAN_CONTEXT_SOURCE: source,
        PLAN_CONTEXT_SOURCES_CONNECTION: UserOAuthSourceConnection(source=source, identifier=f"{PREFIX}new"),
    })
    session = client.session
    session[SESSION_KEY_PLAN] = plan
    session.save()
    client.cookies[COOKIE] = SessionMiddleware.encode_session(session.session_key, AnonymousUser())
    return client


def authorize_path(provider_name, redirect):
    provider = OAuth2Provider.objects.get(name=provider_name)
    query = urlencode({"client_id": provider.client_id, "redirect_uri": redirect, "response_type": "code",
                       "scope": "openid profile", "state": "layout-probe"})
    return f"/application/o/authorize/?{query}"


User.objects.filter(username__startswith=PREFIX).delete()
plain = make_user("plain")
second = make_user("totp", totp=True)
owing = make_user("terms", terms=False)
outsider = make_user("outsider")

emit("sign-in", "/if/flow/miconnect-auth/")
emit("not-found", "/layout-probe-no-such-page")
client, component = half_way("password-login", plain.username, None)
assert component == "ak-stage-password", component
emit("password", "/if/flow/password-login/?query=", client)
client, component = half_way("password-login", second.username, PASSWORD)
assert component == "ak-stage-authenticator-validate", component
emit("second-factor", "/if/flow/password-login/?query=", client)
emit("terms", authorize_path("miconnect-canari", "https://canari-emse.fr/auth/callback"), signed_in(owing))
emit("access-denied", authorize_path("miconnect-reseau", "https://reseau.rootz-emse.fr/auth/callback"), signed_in(outsider))
# The campus list the first sign-in offers comes from Canari's push; a fresh instance holds none.
grid = Group.objects.get(name="canari-campus-grid")
grid.attributes = {"grid": {"campuses": [{"slug": "saint-etienne", "label": "Saint-Étienne"}, {"slug": "gardanne", "label": "Gardanne"}], "formations": [{"slug": "ICM", "label": "ICM", "campuses": ["saint-etienne"]}]}}
grid.save(update_fields=["attributes"])
emit("first-sign-in", "/if/flow/miconnect-enrollment/", first_sign_in())
emit("totp-setup", "/if/flow/default-authenticator-totp-setup/", signed_in(plain))
ak_marker("LAYOUT-STATES-OK")
