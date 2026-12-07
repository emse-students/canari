"""Proves the `signin_via_alumni` claim (10-mappings.yaml, `miconnect-claim-signin-source`) says which
source THIS sign-in came through, and travels the way core-service and the client rely on.

Run through `ak shell` by test-blueprints.sh, after the blueprints applied (NEVER on production: it
creates users and redeems codes). A passing computer's leave ends on the source's own logout
(docs/wiki/visitor-sign-in.md#the-alumni-leave-ends-on-alumnforces-single-logout), so Canari needs to
know, per sign-in, whether it was the Alumni one. The Alumni flows stamp the browser session
(`miconnect-stamp-alumni-sign-in`) and the mapping reads the stamp from the session of the token. It
prints `SIGNIN-SOURCE-OK` when every assertion held.

Part 1 EVALUATES the stamping policy: it stamps for the Alumni source's flow context and for no other,
and always passes (it must never keep the login stage from running); and checks it is bound to the
login stage of BOTH flows an Alumni sign-in can end in.
Part 2 drives the REAL authorize and token endpoints, as core-service redeems a code, and MEASURES the
userinfo: `true` for a stamped session, `false` for an unstamped one, absent from the id_token.
Part 3 evaluates the mapping with no session on the token: `null`, which core-service accuses.
"""
import base64
import json
import secrets
from urllib.parse import parse_qs, urlencode, urlparse

from django.conf import settings
from django.test import Client, RequestFactory

from authentik.core.models import User
from authentik.flows.models import FlowStageBinding
from authentik.policies.expression.models import ExpressionPolicy
from authentik.policies.models import PolicyBinding
from authentik.policies.types import PolicyRequest
from authentik.providers.oauth2.models import OAuth2Provider, ScopeMapping
from authentik.root.middleware import SessionMiddleware
from authentik.sources.oauth.models import OAuthSource
from authentik.sources.saml.models import SAMLSource
from authentik.stages.prompt.models import Prompt

STAMP_KEY = "canari_signin_source"
POLICY = "miconnect-stamp-alumni-sign-in"
MAPPING = "miconnect-claim-signin-source"
CANARI_PROVIDERS = ["miconnect-canari", "miconnect-canari-dev", "miconnect-canari-local"]


def check(condition, message):
    if not condition:
        raise AssertionError(message)
    print(f"  ok   {message}", flush=True)


policy = ExpressionPolicy.objects.get(name=POLICY)
mapping = ScopeMapping.objects.get(name=MAPPING)
check(mapping.scope_name == "profile", "the claim rides scope profile, like alumni_linked")
bound = {p.name for p in OAuth2Provider.objects.filter(property_mappings=mapping)}
check(bound == set(CANARI_PROVIDERS), f"bound to Canari's three providers and no other ({sorted(bound)})")
for name in CANARI_PROVIDERS:
    check(
        OAuth2Provider.objects.get(name=name).include_claims_in_id_token is False,
        f"{name} copies no scope claim into the id_token",
    )

for flow_slug in ("miconnect-enrollment", "miconnect-alumni-authentication"):
    login = FlowStageBinding.objects.get(target__slug=flow_slug, stage__name="miconnect-login")
    check(
        PolicyBinding.objects.filter(target=login, policy=policy).exists(),
        f"the stamp is bound to the login stage of {flow_slug}",
    )
    check(
        login.evaluate_on_plan is False and login.re_evaluate_policies is True,
        f"{flow_slug}: it runs when the login stage is due, in the request that logs in",
    )

alumni_source = SAMLSource.objects.get(slug="alumni")
cas_source = OAuthSource.objects.get(slug="cas-emse")
TERMS = Prompt.objects.get(name="miconnect-consent-prompt-version").initial_value
made = []


def account(username):
    user = User.objects.create(username=username, email=f"{username}@canari.emse.fr", name="Source Probe")
    user.attributes["cgu_version"] = TERMS
    user.save()
    made.append(user)
    return user


def stamp_for(user, source):
    """Runs the policy as the flow does; returns (passed, the session dict it left)."""
    request = PolicyRequest(user)
    request.http_request = RequestFactory().get("/")
    request.http_request.session = {}
    request.context = {} if source is None else {"source": source}
    result = policy.passes(request)
    return result.passing, request.http_request.session


def signed_in_client(user, stamped):
    # authentik's session cookie is a signed JWT: re-encoded with its own middleware (test-pkce.py).
    client = Client(HTTP_HOST="localhost")
    client.force_login(user)
    if stamped:
        session = client.session
        session[STAMP_KEY] = "alumni"
        session.save()
    key = client.session.session_key
    client.cookies[settings.SESSION_COOKIE_NAME] = SessionMiddleware.encode_session(key, user)
    return client


def authorization_redirect(provider):
    for uri in provider.redirect_uris:
        if "authorization" in str(getattr(uri, "redirect_uri_type", "authorization")):
            return uri.url
    raise AssertionError(f"{provider.name} has no authorization redirect URI")


def sign_in(user, stamped, provider_name="miconnect-canari-dev", scope="openid profile"):
    """Authorize then redeem, as core-service does. Returns (id_token claims, userinfo)."""
    provider = OAuth2Provider.objects.get(name=provider_name)
    redirect = authorization_redirect(provider)
    client = signed_in_client(user, stamped)
    state = secrets.token_urlsafe(16)
    query = urlencode(
        {"client_id": provider.client_id, "redirect_uri": redirect, "response_type": "code", "scope": scope, "state": state}
    )
    response = client.get(f"/application/o/authorize/?{query}")
    target = response.get("Location", "") if response.status_code in (301, 302) else ""
    if not target.startswith(redirect):
        body = client.get(f"/api/v3/flows/executor/{provider.authorization_flow.slug}/?{urlencode({'query': query})}").json()
        target = body.get("to", "")
        assert target.startswith(redirect), f"authorize ended elsewhere: {json.dumps(body)[:400]}"
    code = parse_qs(urlparse(target).query)["code"][0]
    form = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect,
        "client_id": provider.client_id,
        "client_secret": provider.client_secret,
    }
    answer = Client(HTTP_HOST="localhost").post(
        "/application/o/token/", data=urlencode(form), content_type="application/x-www-form-urlencoded"
    )
    assert answer.status_code == 200, f"the code was not redeemed: {answer.status_code} {answer.content[:200]}"
    token = answer.json()
    payload = token["id_token"].split(".")[1]
    id_claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    userinfo = Client(HTTP_HOST="localhost").get(
        "/application/o/userinfo/", HTTP_AUTHORIZATION=f"Bearer {token['access_token']}"
    ).json()
    return id_claims, userinfo


try:
    # Part 1 - who is stamped.
    person = account("sso.stamp")
    passed, session = stamp_for(person, alumni_source)
    check(passed and session == {STAMP_KEY: "alumni"}, "an Alumni source flow stamps the session and passes")
    passed, session = stamp_for(person, cas_source)
    check(passed and session == {}, "a CAS source flow stamps nothing and still passes")
    passed, session = stamp_for(person, None)
    check(passed and session == {}, "a flow with no source (a password sign-in) stamps nothing and still passes")

    # Part 2 - how it travels, measured on the real endpoints.
    id_claims, userinfo = sign_in(person, stamped=True)
    check(userinfo.get("signin_via_alumni") is True, f"a stamped session: the userinfo says true ({userinfo.get('signin_via_alumni')!r})")
    check("signin_via_alumni" not in id_claims, "the claim is NOT in the id_token")

    id_claims, userinfo = sign_in(person, stamped=False)
    check(userinfo.get("signin_via_alumni") is False, f"an unstamped session: the userinfo says false ({userinfo.get('signin_via_alumni')!r})")

    _, userinfo = sign_in(person, stamped=True, provider_name="miconnect-canari-local")
    check(userinfo.get("signin_via_alumni") is True, "the local estate's provider carries it too")

    # Part 3 - no session on the token: unknown, never false.
    check(
        mapping.evaluate(user=person, request=None) == {"signin_via_alumni": None},
        "a token with no session says null (unknown), which core-service accuses",
    )
finally:
    for user in made:
        user.delete()

ak_marker("SIGNIN-SOURCE-OK")
