use super::*;
use crate::audience::PresenceAudience;
use axum::{Json, Router, extract::Path, routing::get};
use tokio_tungstenite::tungstenite::{Error as WsError, Message as WsMessage};

const SECRET: &str = "test-secret";
const INTERNAL: &str = "internal-secret-for-tests";

// ── Configuration ────────────────────────────────────────────────────────────────────────────────

#[test]
fn one_host_port_is_the_only_upstream_accepted() {
    assert_eq!(
        Upstream::parse("partage.emse.fr:443"),
        Ok(Upstream {
            host: "partage.emse.fr".into(),
            port: 443
        })
    );
    assert!(Upstream::parse("127.0.0.1:9993").is_ok());
    for refused in [
        "",
        "partage.emse.fr",
        "partage.emse.fr:",
        "partage.emse.fr:0",
        "partage.emse.fr:65536",
        "partage.emse.fr:443,other.example:443",
        "partage.emse.fr:443 other.example:443",
        " partage.emse.fr:443",
        "https://partage.emse.fr:443",
        "partage.emse.fr:443/service/soap",
        "*.emse.fr:443",
        "*:443",
        "user@partage.emse.fr:443",
        ":443",
        ".emse.fr:443",
        "[::1]:443",
        "partage.emse.fr:+443",
    ] {
        assert!(
            matches!(
                Upstream::parse(refused),
                Err(ConfigRefusal::NotOneHostPort(_))
            ),
            "{refused:?} must be refused"
        );
    }
}

#[test]
fn the_relay_is_off_unless_switched_on() {
    let off = |v: Option<&str>| {
        RelayConfig::from_values(
            v,
            Some("partage.emse.fr:443"),
            Some("http://core"),
            Some("s"),
        )
    };
    assert_eq!(off(None), Ok(None));
    assert_eq!(off(Some("")), Ok(None));
    assert_eq!(off(Some("0")), Ok(None));
    assert_eq!(off(Some("false")), Ok(None));
    assert!(off(Some("1")).unwrap().is_some());
    assert!(off(Some("true")).unwrap().is_some());
    // A value that is neither stops the gateway rather than guessing.
    assert_eq!(
        off(Some("yes")),
        Err(ConfigRefusal::UnreadableSwitch("yes".into()))
    );
}

#[test]
fn an_incomplete_on_is_refused_at_startup() {
    assert_eq!(
        RelayConfig::from_values(Some("1"), None, Some("http://core"), Some("s")),
        Err(ConfigRefusal::NoUpstream)
    );
    assert!(matches!(
        RelayConfig::from_values(Some("1"), Some("a:1,b:2"), Some("http://core"), Some("s")),
        Err(ConfigRefusal::NotOneHostPort(_))
    ));
    assert_eq!(
        RelayConfig::from_values(Some("1"), Some("partage.emse.fr:443"), None, Some("s")),
        Err(ConfigRefusal::NoEligibilitySource("CORE_SERVICE_URL"))
    );
    assert_eq!(
        RelayConfig::from_values(
            Some("1"),
            Some("partage.emse.fr:443"),
            Some("http://c"),
            Some("")
        ),
        Err(ConfigRefusal::NoEligibilitySource("INTERNAL_SECRET"))
    );
    // Off, nothing else is read: an absent upstream is not a refusal.
    assert_eq!(RelayConfig::from_values(None, None, None, None), Ok(None));
}

// ── Eligibility ──────────────────────────────────────────────────────────────────────────────────

#[test]
fn the_classes_are_the_contracts() {
    let contract: serde_json::Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../libs/contracts/mail-domains.json"
    )))
    .unwrap();
    let mut listed: Vec<&str> = contract["classes"]
        .as_object()
        .unwrap()
        .values()
        .map(|c| c.as_str().unwrap())
        .collect();
    listed.sort_unstable();
    listed.dedup();
    let mut ours = MAIL_CLASSES.to_vec();
    ours.sort_unstable();
    assert_eq!(listed, ours);
}

#[test]
fn only_the_exact_classes_are_eligible() {
    assert!(is_eligible_class("student"));
    assert!(is_eligible_class("staff"));
    for refused in ["", "none", "Student", "alumni", "etu.emse.fr"] {
        assert!(!is_eligible_class(refused), "{refused:?}");
    }
}

/// A fake core-service answering `GET /api/internal/users/:id/mail-class`: `classes` maps an
/// account to its stored class, `null` for a known account with none; an absent account is a 404;
/// the account `broken` answers 503 (its database unreachable there).
async fn fake_core(classes: &[(&str, Option<&str>)]) -> String {
    let table: HashMap<String, Option<String>> = classes
        .iter()
        .map(|(a, d)| (a.to_string(), d.map(str::to_string)))
        .collect();
    let app = Router::new().route(
        "/api/internal/users/{id}/mail-class",
        get(move |Path(id): Path<String>, headers: HeaderMap| {
            let table = table.clone();
            async move {
                if headers
                    .get("x-internal-secret")
                    .and_then(|v| v.to_str().ok())
                    != Some(INTERNAL)
                {
                    return StatusCode::FORBIDDEN.into_response();
                }
                if id == "broken" {
                    return StatusCode::SERVICE_UNAVAILABLE.into_response();
                }
                match table.get(&id) {
                    Some(class) => Json(serde_json::json!({ "mailClass": class })).into_response(),
                    None => StatusCode::NOT_FOUND.into_response(),
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

#[tokio::test]
async fn core_services_answers_are_read_and_its_failures_are_not_answers() {
    let base = fake_core(&[("student", Some("student")), ("noaddress", None)]).await;
    let asks = Eligibility::new(base.clone(), INTERNAL.into());
    assert_eq!(
        asks.class_of("student").await.unwrap().as_deref(),
        Some("student")
    );
    assert_eq!(asks.class_of("noaddress").await.unwrap(), None);
    // Unknown: an answer, and not eligible.
    assert_eq!(asks.class_of("stranger").await.unwrap(), None);
    assert!(matches!(
        asks.class_of("broken").await,
        Err(EligibilityError::Upstream(503))
    ));
    // A refused secret is a fault, never "not eligible".
    let wrong = Eligibility::new(base, "not-ours".into());
    assert!(matches!(
        wrong.class_of("student").await,
        Err(EligibilityError::Upstream(403))
    ));
    let down = Eligibility::new("http://127.0.0.1:1".into(), INTERNAL.into());
    assert!(matches!(
        down.class_of("student").await,
        Err(EligibilityError::Unreachable(_))
    ));
}

#[test]
fn an_account_id_is_one_path_segment() {
    assert_eq!(urlencode_segment("abc-123_x.y~"), "abc-123_x.y~");
    assert_eq!(urlencode_segment("a/../b?c"), "a%2F..%2Fb%3Fc");
}

// ── Record counting ──────────────────────────────────────────────────────────────────────────────

#[test]
fn records_are_counted_by_type_across_any_split() {
    // A handshake record of 3 bytes, a CCS of 1, then application data of 4.
    let stream: Vec<u8> = [
        &[22, 3, 3, 0, 3, 1, 2, 3][..],
        &[20, 3, 3, 0, 1, 1][..],
        &[23, 3, 3, 0, 4, 9, 9, 9, 9][..],
    ]
    .concat();
    for split in 0..=stream.len() {
        let mut counter = RecordCounter::default();
        counter.observe(&stream[..split]);
        counter.observe(&stream[split..]);
        assert_eq!(
            (
                counter.handshake,
                counter.change_cipher_spec,
                counter.application_data,
                counter.alert,
                counter.other
            ),
            (1, 1, 1, 0, 0),
            "split at {split}"
        );
    }
    let mut not_tls = RecordCounter::default();
    not_tls.observe(b"GET / HTTP/1.1\r\n");
    assert!(not_tls.other >= 1);
}

// ── Dialling: the failure kind is a type ─────────────────────────────────────────────────────────

#[tokio::test]
async fn a_name_that_does_not_resolve_is_a_lookup_failure_not_a_connect_failure() {
    // `.invalid` is reserved (RFC 6761): it never resolves, on any resolver.
    let up = Upstream::parse("mail.upstream.invalid:443").unwrap();
    assert!(matches!(
        dial_upstream(&up).await,
        Err(DialError::Lookup(_))
    ));
    // A resolved address that refuses is the other kind.
    let up = Upstream::parse("127.0.0.1:1").unwrap();
    assert!(matches!(
        dial_upstream(&up).await,
        Err(DialError::Connect(_))
    ));
}

#[tokio::test]
async fn the_startup_lookup_returns_what_it_concluded() {
    let bad = Upstream::parse("mail.upstream.invalid:443").unwrap();
    // The control is a name that does not resolve either: the resolver is the suspect.
    assert_eq!(
        report_startup_lookup(&bad, Some("control.invalid")).await,
        StartupVerdict::Unresolved(ControlVerdict::ResolverNotReady)
    );
    assert_eq!(
        report_startup_lookup(&bad, None).await,
        StartupVerdict::Unresolved(ControlVerdict::NoControl)
    );
    // `localhost` is no DNS name, so it gives no verdict.
    assert_eq!(
        report_startup_lookup(&bad, Some("localhost")).await,
        StartupVerdict::Unresolved(ControlVerdict::NotAName)
    );
    assert_eq!(
        report_startup_lookup(&Upstream::parse("127.0.0.1:9").unwrap(), None).await,
        StartupVerdict::Resolved
    );
}

#[tokio::test]
async fn an_ip_control_host_gives_no_verdict() {
    let bad = Upstream::parse("mail.upstream.invalid:443").unwrap();
    for host in ["10.0.0.5", "::1", "2001:db8::1", "LOCALHOST"] {
        assert_eq!(
            report_startup_lookup(&bad, Some(host)).await,
            StartupVerdict::Unresolved(ControlVerdict::NotAName),
            "{host}"
        );
    }
    assert_eq!(host_of_url("http://[::1]:3012/x"), Some("::1"));
    assert!(control_is_not_a_name(
        host_of_url("http://[::1]:3012").unwrap()
    ));
    assert!(!control_is_not_a_name("mesh"));
}

#[tokio::test]
async fn a_successful_lookup_sets_the_marker_even_when_the_connect_fails() {
    let marker = std::sync::atomic::AtomicU64::new(0);
    // 127.0.0.1:1 resolves, then the connect is refused.
    let up = Upstream::parse("127.0.0.1:1").unwrap();
    assert!(matches!(
        dial_upstream_marking(&up, &marker).await,
        Err(DialError::Connect(_))
    ));
    assert_ne!(marker.load(std::sync::atomic::Ordering::Relaxed), 0);
    // A name that never resolves leaves a fresh marker untouched.
    let fresh = std::sync::atomic::AtomicU64::new(0);
    let bad = Upstream::parse("mail.upstream.invalid:443").unwrap();
    assert!(matches!(
        dial_upstream_marking(&bad, &fresh).await,
        Err(DialError::Lookup(_))
    ));
    assert_eq!(fresh.load(std::sync::atomic::Ordering::Relaxed), 0);
}

#[test]
fn the_lookup_history_separates_never_resolved_from_resolved_then_failed() {
    assert!(lookup_history(0, 120).contains("no lookup has succeeded"));
    // Stored as seconds + 1: a success at 30 s, now 100 s.
    assert!(lookup_history(31, 100).contains("succeeded 70 s ago"));
}

#[test]
fn the_control_host_is_read_from_the_service_url() {
    assert_eq!(host_of_url("http://mesh:3012"), Some("mesh"));
    assert_eq!(
        host_of_url("http://core-service:3012/api?x=1"),
        Some("core-service")
    );
    assert_eq!(host_of_url("http://u:p@mesh:3012/"), Some("mesh"));
    assert_eq!(host_of_url("mesh:3012"), None);
    assert_eq!(host_of_url("http://:3012"), None);
}

// ── Places ───────────────────────────────────────────────────────────────────────────────────────

fn relay_to(upstream: &str, core: String) -> MailRelay {
    MailRelay::new(RelayConfig {
        upstream: Upstream::parse(upstream).unwrap(),
        core_url: core,
        internal_secret: INTERNAL.into(),
    })
}

#[test]
fn the_per_account_cap_holds_two_clients_each_with_a_watcher_and_a_reconnect() {
    // Mail lot 4: per client the screens' connection + the watcher's, and a reconnect of each.
    let per_client = 2 + 2;
    assert!(MAX_MAIL_CONNECTIONS_PER_ACCOUNT >= 2 * per_client);
    let relay = Arc::new(relay_to("127.0.0.1:9", String::new()));
    let now = Instant::now();
    let held: Vec<_> = (0..MAX_MAIL_CONNECTIONS_PER_ACCOUNT)
        .map(|_| {
            relay
                .admit("a", RelayPurpose::Screen, now)
                .expect("within the cap")
        })
        .collect();
    assert_eq!(held.len(), MAX_MAIL_CONNECTIONS_PER_ACCOUNT);
    assert_eq!(
        relay.admit("a", RelayPurpose::Screen, now).err(),
        Some(PlaceRefusal::Account),
        "and no further"
    );
}

#[test]
fn places_are_capped_per_account_then_per_process_and_given_back() {
    let mut relay = relay_to("127.0.0.1:9", String::new());
    relay.max_per_account = 2;
    relay.max_total = 3;
    let relay = Arc::new(relay);
    let now = Instant::now();
    let a1 = relay.admit("a", RelayPurpose::Screen, now).unwrap();
    let _a2 = relay.admit("a", RelayPurpose::Screen, now).unwrap();
    assert_eq!(
        relay.admit("a", RelayPurpose::Screen, now).err(),
        Some(PlaceRefusal::Account)
    );
    let _b1 = relay.admit("b", RelayPurpose::Screen, now).unwrap();
    assert_eq!(
        relay.admit("c", RelayPurpose::Screen, now).err(),
        Some(PlaceRefusal::Process)
    );
    // The account is counted first: the narrower reason is named.
    assert_eq!(
        relay.admit("a", RelayPurpose::Screen, now).err(),
        Some(PlaceRefusal::Account)
    );
    drop(a1);
    assert!(
        relay.admit("c", RelayPurpose::Screen, now).is_ok(),
        "a place given back is free again"
    );
}

#[test]
fn the_process_cap_is_said_once_per_episode() {
    let mut relay = relay_to("127.0.0.1:9", String::new());
    relay.max_total = 2;
    let relay = Arc::new(relay);
    let now = Instant::now();
    let a = relay.admit("a", RelayPurpose::Screen, now).unwrap();
    let _b = relay.admit("b", RelayPurpose::Screen, now).unwrap();
    assert_eq!(
        relay.admit("c", RelayPurpose::Screen, now).err(),
        Some(PlaceRefusal::Process)
    );
    assert_eq!(
        relay.admit("d", RelayPurpose::Screen, now).err(),
        Some(PlaceRefusal::Process)
    );
    // Two refusals counted: the next one is the third, not said.
    assert_eq!(relay.refusals.hit(PROCESS_FULL), None);
    drop(a);
    drop(_b);
    relay.admit("c", RelayPurpose::Screen, now).unwrap();
    assert_eq!(
        relay.refusals.hit(PROCESS_FULL),
        Some(1),
        "a place admitted with room to spare ends the episode"
    );
}

#[test]
fn the_screens_keep_their_reserve_when_the_watchers_fill_their_share() {
    let mut relay = relay_to("127.0.0.1:9", String::new());
    relay.max_total = 4;
    relay.max_watchers = 2;
    let relay = Arc::new(relay);
    let now = Instant::now();
    let wa = relay.admit("a", RelayPurpose::Watch, now).unwrap();
    let _wb = relay.admit("b", RelayPurpose::Watch, now).unwrap();
    assert_eq!(
        relay.admit("c", RelayPurpose::Watch, now).err(),
        Some(PlaceRefusal::WatchShare),
        "a third watcher would eat into the screens' places"
    );
    let _sc = relay.admit("c", RelayPurpose::Screen, now).unwrap();
    let _sd = relay.admit("d", RelayPurpose::Screen, now).unwrap();
    // Screens may take the whole relay; past it everyone is refused, the process cap named.
    assert_eq!(
        relay.admit("e", RelayPurpose::Screen, now).err(),
        Some(PlaceRefusal::Process)
    );
    drop(wa);
    assert_eq!(
        relay
            .admit("e", RelayPurpose::Watch, now)
            .ok()
            .map(|p| p.purpose),
        Some(RelayPurpose::Watch),
        "a watcher's place given back is a watcher's place again"
    );
}

#[test]
fn a_screen_place_given_back_does_not_shrink_the_watchers_count() {
    let mut relay = relay_to("127.0.0.1:9", String::new());
    relay.max_watchers = 1;
    let relay = Arc::new(relay);
    let now = Instant::now();
    let _w = relay.admit("a", RelayPurpose::Watch, now).unwrap();
    drop(relay.admit("a", RelayPurpose::Screen, now).unwrap());
    assert_eq!(
        relay.admit("b", RelayPurpose::Watch, now).err(),
        Some(PlaceRefusal::WatchShare),
        "the watcher still holds the share's one place"
    );
}

#[test]
fn the_watchers_share_is_said_once_per_episode() {
    let mut relay = relay_to("127.0.0.1:9", String::new());
    relay.max_watchers = 2;
    let relay = Arc::new(relay);
    let now = Instant::now();
    let a = relay.admit("a", RelayPurpose::Watch, now).unwrap();
    let b = relay.admit("b", RelayPurpose::Watch, now).unwrap();
    assert!(relay.admit("c", RelayPurpose::Watch, now).is_err());
    assert!(relay.admit("d", RelayPurpose::Watch, now).is_err());
    // Two refusals counted: the next one is the third, not said.
    assert_eq!(relay.refusals.hit(WATCH_SHARE_FULL), None);
    drop(a);
    drop(b);
    relay.admit("c", RelayPurpose::Watch, now).unwrap();
    assert_eq!(
        relay.refusals.hit(WATCH_SHARE_FULL),
        Some(1),
        "a watcher admitted with room to spare in the share ends the episode"
    );
}

#[test]
fn the_purpose_is_a_screen_unless_declared_a_watcher() {
    assert_eq!(RelayPurpose::parse(None), Ok(RelayPurpose::Screen));
    assert_eq!(RelayPurpose::parse(Some("watch")), Ok(RelayPurpose::Watch));
    for refused in ["", "screen", "Watch", "watch ", "watcher"] {
        assert!(
            RelayPurpose::parse(Some(refused)).is_err(),
            "{refused:?} is no purpose"
        );
    }
}

#[test]
fn new_connections_are_capped_per_account_over_a_rolling_minute() {
    let mut relay = relay_to("127.0.0.1:9", String::new());
    relay.max_new_per_window = 3;
    let relay = Arc::new(relay);
    let t0 = Instant::now();
    // Opened and closed at once: what is counted is the OPENS, not what is held.
    for s in 0..3 {
        drop(
            relay
                .admit("a", RelayPurpose::Screen, t0 + Duration::from_secs(s))
                .unwrap(),
        );
    }
    let refused = relay.admit("a", RelayPurpose::Screen, t0 + Duration::from_secs(30));
    assert_eq!(refused.err(), Some(PlaceRefusal::Rate));
    // Another account has its own window.
    assert!(
        relay
            .admit("b", RelayPurpose::Screen, t0 + Duration::from_secs(30))
            .is_ok()
    );
    // A refused open is not counted: the first open leaves the window at t0 + 60 s, and one more
    // is admitted then, the second still inside.
    let at_60 = relay.admit("a", RelayPurpose::Screen, t0 + Duration::from_secs(60));
    assert!(at_60.is_ok(), "the first open left the window");
    drop(at_60);
    let at_60 = relay.admit("a", RelayPurpose::Screen, t0 + Duration::from_secs(60));
    assert_eq!(at_60.err(), Some(PlaceRefusal::Rate));
}

#[test]
fn bytes_are_budgeted_per_account_over_a_rolling_window() {
    let mut relay = relay_to("127.0.0.1:9", String::new());
    relay.byte_budget = 1_000;
    relay.byte_budget_window = Duration::from_secs(3_600);
    let relay = Arc::new(relay);
    let t0 = Instant::now();
    // Several connections of one account share ONE budget.
    assert_eq!(relay.charge("a", 600, t0), (600, true));
    assert_eq!(
        relay.charge("a", 400, t0 + Duration::from_secs(10)),
        (1_000, true)
    );
    assert_eq!(
        relay.charge("a", 1, t0 + Duration::from_secs(20)),
        (1_001, false)
    );
    assert_eq!(
        relay
            .admit("a", RelayPurpose::Screen, t0 + Duration::from_secs(30))
            .err(),
        Some(PlaceRefusal::Budget)
    );
    // Another account is not charged for it.
    assert!(
        relay
            .admit("b", RelayPurpose::Screen, t0 + Duration::from_secs(30))
            .is_ok()
    );
    // The first 600 bytes leave the window an hour after they moved; the account is admitted again.
    assert!(
        relay
            .admit("a", RelayPurpose::Screen, t0 + Duration::from_secs(3_600))
            .is_ok()
    );
}

// ── The route, served ────────────────────────────────────────────────────────────────────────────

fn token_of(user: &str) -> String {
    jsonwebtoken::encode(
        &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::HS256),
        &crate::models::Claims {
            sub: user.to_string(),
            exp: 4_000_000_000,
            kind: Some("access".to_string()),
        },
        &jsonwebtoken::EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
    )
    .unwrap()
}

/// A TCP server that sends back every byte it receives, as the upstream would answer.
async fn echo_upstream() -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                return;
            };
            tokio::spawn(async move {
                let (mut rx, mut tx) = socket.split();
                let _ = tokio::io::copy(&mut rx, &mut tx).await;
            });
        }
    });
    addr.to_string()
}

/// Serves `/api/mail/relay` over a state whose relay is `relay` (none = off); returns the URL of
/// `user`'s socket.
async fn serve(relay: Option<MailRelay>) -> impl Fn(&str) -> String {
    serve_shared(relay.map(Arc::new)).await
}

/// [`serve`] over a relay the test keeps a handle on (to await [`MailRelay::freed`]).
async fn serve_shared(relay: Option<Arc<MailRelay>>) -> impl Fn(&str) -> String {
    let mut state = AppState::new(
        redis::Client::open("redis://127.0.0.1:1/").unwrap(),
        crate::state::DerivedSecrets::for_tests(SECRET),
        crate::access_token::AccessKeys::legacy_for_tests(SECRET),
        PresenceAudience::new(String::new(), String::new(), String::new()),
    );
    state.upgrade_origins = crate::origin::UpgradeOrigins::parse("https://app.example");
    state.mail_relay = relay;
    let app = Router::new()
        .route("/api/mail/relay", get(mail_relay_handler))
        .with_state(Arc::new(state));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    move |user: &str| format!("ws://{addr}/api/mail/relay?ct={}", token_of(user))
}

type Client =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn open(url: &str) -> Result<Client, StatusCode> {
    match crate::socket_ticket::connect_with_cookie(url).await {
        Ok((socket, _)) => Ok(socket),
        Err(WsError::Http(answer)) => Err(answer.status()),
        Err(other) => panic!("neither a socket nor an HTTP answer: {other:?}"),
    }
}

/// The next binary frame, or the close code that ended the socket.
async fn next_binary_or_close(socket: &mut Client) -> Result<Vec<u8>, Option<u16>> {
    loop {
        match socket.next().await {
            Some(Ok(WsMessage::Binary(b))) => return Ok(b.to_vec()),
            Some(Ok(WsMessage::Close(frame))) => return Err(frame.map(|f| u16::from(f.code))),
            Some(Ok(_)) => continue,
            Some(Err(_)) | None => return Err(None),
        }
    }
}

#[tokio::test]
async fn bytes_cross_the_relay_both_ways_unchanged() {
    let core = fake_core(&[("student", Some("student"))]).await;
    let url = serve(Some(relay_to(&echo_upstream().await, core))).await;
    let mut socket = open(&url("student")).await.unwrap();
    // A handshake record, as a client's first bytes would be; then a second message.
    let hello = vec![22u8, 3, 1, 0, 4, 1, 0, 0, 0];
    socket
        .send(WsMessage::Binary(hello.clone().into()))
        .await
        .unwrap();
    assert_eq!(next_binary_or_close(&mut socket).await.unwrap(), hello);
    let data: Vec<u8> = (0..=255u8).collect();
    socket
        .send(WsMessage::Binary(data.clone().into()))
        .await
        .unwrap();
    let mut echoed = Vec::new();
    while echoed.len() < data.len() {
        echoed.extend(next_binary_or_close(&mut socket).await.unwrap());
    }
    assert_eq!(echoed, data);
}

/// The close code an upgraded socket is refused with at once, before any byte crosses.
async fn refused_with(url: &str) -> Option<u16> {
    let mut socket = open(url).await.expect("an account refusal upgrades first");
    next_binary_or_close(&mut socket).await.err().flatten()
}

#[tokio::test]
async fn an_ineligible_account_is_closed_with_its_code_before_any_byte() {
    let core = fake_core(&[("alumnus", Some("alumni")), ("noaddress", None)]).await;
    let url = serve(Some(relay_to(&echo_upstream().await, core))).await;
    for account in ["alumnus", "noaddress", "stranger"] {
        assert_eq!(
            refused_with(&url(account)).await,
            Some(close_code::NOT_ELIGIBLE),
            "{account}"
        );
    }
}

#[tokio::test]
async fn an_eligibility_nobody_could_establish_is_its_own_code_not_a_refusal() {
    let core = fake_core(&[]).await;
    let url = serve(Some(relay_to(&echo_upstream().await, core))).await;
    assert_eq!(
        refused_with(&url("broken")).await,
        Some(close_code::UNAVAILABLE)
    );
}

#[test]
fn the_close_codes_are_distinct_and_in_the_private_range() {
    let codes = [
        close_code::UPSTREAM_CLOSED,
        close_code::BYTE_CAP,
        close_code::UPSTREAM_ERROR,
        close_code::PROTOCOL,
        close_code::IDLE,
        close_code::NOT_ELIGIBLE,
        close_code::CAP,
        close_code::UNAVAILABLE,
        close_code::WATCH_SHARE,
        close_code::TOO_LARGE,
    ];
    let mut sorted = codes.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted.len(), codes.len());
    assert!(codes.iter().all(|c| (4000..5000).contains(c)));
    // The client reads the same numbers (frontend/src/lib/mail/relayTransport.ts, RELAY_CLOSE).
    let client = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../frontend/src/lib/mail/relayTransport.ts"
    ));
    for (name, code) in [
        ("UPSTREAM_CLOSED", close_code::UPSTREAM_CLOSED),
        ("BYTE_CAP", close_code::BYTE_CAP),
        ("UPSTREAM_ERROR", close_code::UPSTREAM_ERROR),
        ("PROTOCOL", close_code::PROTOCOL),
        ("IDLE", close_code::IDLE),
        ("NOT_ELIGIBLE", close_code::NOT_ELIGIBLE),
        ("CAP", close_code::CAP),
        ("UNAVAILABLE", close_code::UNAVAILABLE),
        ("WATCH_SHARE", close_code::WATCH_SHARE),
        ("TOO_LARGE", close_code::TOO_LARGE),
    ] {
        assert!(
            client.contains(&format!("  {name}: {code},")),
            "relayTransport.ts must name {name}: {code}"
        );
    }
}

#[tokio::test]
async fn the_route_is_a_404_while_the_switch_is_off() {
    let url = serve(None).await;
    assert_eq!(
        open(&url("student")).await.err(),
        Some(StatusCode::NOT_FOUND)
    );
}

#[tokio::test]
async fn no_token_or_a_foreign_origin_opens_nothing() {
    let core = fake_core(&[("student", Some("student"))]).await;
    let url = serve(Some(relay_to(&echo_upstream().await, core))).await;
    let bare = url("student");
    let bare = bare.split('?').next().unwrap().to_string();
    assert_eq!(open(&bare).await.err(), Some(StatusCode::UNAUTHORIZED));

    let mut request = crate::socket_ticket::cookie_request(&url("student"));
    request
        .headers_mut()
        .insert("origin", "https://other.example".parse().unwrap());
    match tokio_tungstenite::connect_async(request).await {
        Err(WsError::Http(answer)) => assert_eq!(answer.status(), StatusCode::FORBIDDEN),
        other => panic!("expected a 403, got {:?}", other.map(|_| ())),
    }
}

/// THE `?token=` REFUSAL (2026-12-31): an account access token in the relay's query is a 401 (said by one
/// WARN that never holds the token), while the same token in the cookie opens. Fails if the query arm of
/// the chooser comes back.
#[tokio::test]
async fn an_account_token_in_the_query_opens_nothing_while_the_cookie_does() {
    let (_logs, captured) = crate::socket_ticket::capture_logs();
    let core = fake_core(&[("student", Some("student"))]).await;
    let url = serve(Some(relay_to(&echo_upstream().await, core))).await;
    let query_url = url("student").replace("?ct=", "?token=");
    match tokio_tungstenite::connect_async(query_url.clone()).await {
        Err(WsError::Http(answer)) => assert_eq!(answer.status(), StatusCode::UNAUTHORIZED),
        other => panic!("a ?token= must be a 401, got {:?}", other.map(|_| ())),
    }
    let said = String::from_utf8(captured.lock().unwrap().clone()).unwrap();
    assert!(
        said.contains("the ?token= query credential is no longer accepted"),
        "no refusal line: {said}"
    );
    let value = query_url
        .split("token=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap();
    assert!(!said.contains(value));
    assert!(open(&url("student")).await.is_ok());
}

/// Whether a socket at `url` is admitted: a byte sent comes back from the echo upstream.
async fn admitted(url: &str) -> bool {
    let mut socket = open(url).await.unwrap();
    socket
        .send(WsMessage::Binary(vec![7u8].into()))
        .await
        .unwrap();
    next_binary_or_close(&mut socket).await == Ok(vec![7u8])
}

#[tokio::test]
async fn an_account_past_its_cap_is_closed_with_its_code_and_a_closed_socket_frees_its_place() {
    let core = fake_core(&[("student", Some("student"))]).await;
    let mut relay = relay_to(&echo_upstream().await, core);
    relay.max_per_account = 2;
    let relay = Arc::new(relay);
    let url = serve_shared(Some(relay.clone())).await;
    let mut first = open(&url("student")).await.unwrap();
    let _second = open(&url("student")).await.unwrap();
    assert_eq!(refused_with(&url("student")).await, Some(close_code::CAP));
    first.close(None).await.unwrap();
    while first.next().await.is_some() {}
    // The place is given back when the relay's task for `first` ENDS: awaited, never polled. The
    // refusal above held no place, so this is the first place given back in this test.
    relay.freed.notified().await;
    assert!(
        admitted(&url("student")).await,
        "the closed socket's place was given back"
    );
}

#[tokio::test]
async fn once_the_watchers_fill_their_share_a_screen_is_admitted_and_a_watcher_closed_4008() {
    let core = fake_core(&[
        ("w1", Some("student")),
        ("w2", Some("student")),
        ("w3", Some("student")),
        ("reader", Some("staff")),
    ])
    .await;
    let mut relay = relay_to(&echo_upstream().await, core);
    relay.max_total = 3;
    relay.max_watchers = 2;
    let url = serve(Some(relay)).await;
    let watch = |user: &str| format!("{}&use=watch", url(user));
    let mut first = open(&watch("w1")).await.unwrap();
    let mut second = open(&watch("w2")).await.unwrap();
    for socket in [&mut first, &mut second] {
        socket
            .send(WsMessage::Binary(vec![1u8].into()))
            .await
            .unwrap();
        assert_eq!(next_binary_or_close(socket).await, Ok(vec![1u8]));
    }
    assert_eq!(
        refused_with(&watch("w3")).await,
        Some(close_code::WATCH_SHARE),
        "a further watcher is refused, with the share's own code"
    );
    assert!(
        admitted(&url("reader")).await,
        "a screen still finds its place"
    );
}

#[tokio::test]
async fn a_use_that_names_no_purpose_is_a_400_before_the_upgrade_said_once_per_episode() {
    let relay = Arc::new(relay_to("127.0.0.1:9", String::new()));
    let url = serve_shared(Some(relay.clone())).await;
    for _ in 0..2 {
        assert_eq!(
            open(&format!("{}&use=screen", url("anyone"))).await.err(),
            Some(StatusCode::BAD_REQUEST)
        );
    }
    // Two refusals counted: the third is not said.
    assert_eq!(relay.refusals.hit(UNKNOWN_USE), None);
}

#[tokio::test]
async fn an_account_opening_too_fast_is_closed_with_the_cap_code() {
    let core = fake_core(&[("student", Some("student"))]).await;
    let mut relay = relay_to(&echo_upstream().await, core);
    relay.max_new_per_window = 2;
    let url = serve(Some(relay)).await;
    assert!(admitted(&url("student")).await);
    assert!(admitted(&url("student")).await);
    assert_eq!(refused_with(&url("student")).await, Some(close_code::CAP));
}

#[tokio::test]
async fn an_account_past_its_byte_budget_is_closed_mid_connection_and_refused_after() {
    let core = fake_core(&[("student", Some("student"))]).await;
    let mut relay = relay_to(&echo_upstream().await, core);
    relay.byte_budget = 64;
    let url = serve(Some(relay)).await;
    let mut socket = open(&url("student")).await.unwrap();
    socket
        .send(WsMessage::Binary(vec![0u8; 100].into()))
        .await
        .unwrap();
    assert_eq!(
        next_binary_or_close(&mut socket).await,
        Err(Some(close_code::CAP))
    );
    // The budget is the ACCOUNT's: a new connection does not reset it.
    assert_eq!(refused_with(&url("student")).await, Some(close_code::CAP));
}

#[tokio::test]
async fn a_connection_past_its_byte_cap_ends_with_its_code() {
    let core = fake_core(&[("student", Some("student"))]).await;
    let mut relay = relay_to(&echo_upstream().await, core);
    relay.max_bytes = 64;
    let url = serve(Some(relay)).await;
    let mut socket = open(&url("student")).await.unwrap();
    socket
        .send(WsMessage::Binary(vec![0u8; 100].into()))
        .await
        .unwrap();
    assert_eq!(
        next_binary_or_close(&mut socket).await,
        Err(Some(close_code::BYTE_CAP))
    );
}

#[tokio::test]
async fn a_text_frame_ends_the_connection_as_a_protocol_fault() {
    let core = fake_core(&[("student", Some("student"))]).await;
    let url = serve(Some(relay_to(&echo_upstream().await, core))).await;
    let mut socket = open(&url("student")).await.unwrap();
    socket.send(WsMessage::Text("hello".into())).await.unwrap();
    assert_eq!(
        next_binary_or_close(&mut socket).await,
        Err(Some(close_code::PROTOCOL))
    );
}

#[tokio::test]
async fn a_message_above_the_bound_ends_with_its_own_code_and_one_at_the_slice_passes() {
    let core = fake_core(&[("student", Some("student"))]).await;
    let url = serve(Some(relay_to(&echo_upstream().await, core))).await;
    // The client's slice is carried (and echoed back by the upstream).
    let mut socket = open(&url("student")).await.unwrap();
    socket
        .send(WsMessage::Binary(vec![7u8; CLIENT_SEND_SLICE_BYTES].into()))
        .await
        .unwrap();
    assert!(next_binary_or_close(&mut socket).await.is_ok());
    // A whole attachment body in ONE message is refused with a code, not a bare reset.
    let mut socket = open(&url("student")).await.unwrap();
    socket
        .send(WsMessage::Binary(vec![0u8; 1_444_852 + 2048].into()))
        .await
        .unwrap();
    assert_eq!(
        next_binary_or_close(&mut socket).await,
        Err(Some(close_code::TOO_LARGE))
    );
}

#[test]
fn the_client_slice_is_below_the_relays_bound() {
    const { assert!(CLIENT_SEND_SLICE_BYTES <= MAX_CLIENT_MESSAGE_BYTES / 2) };
    let client = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../frontend/src/lib/mail/relayTransport.ts"
    ));
    assert!(
        client.contains(&format!(
            "RELAY_MAX_MESSAGE_BYTES = {} * 1024;",
            CLIENT_SEND_SLICE_BYTES / 1024
        )),
        "relayTransport.ts must cut its sends at CLIENT_SEND_SLICE_BYTES"
    );
}

#[tokio::test]
async fn the_upstream_closing_ends_the_socket_with_its_code() {
    // An upstream that accepts and closes at once.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            drop(socket);
        }
    });
    let core = fake_core(&[("student", Some("student"))]).await;
    let url = serve(Some(relay_to(&addr, core))).await;
    let mut socket = open(&url("student")).await.unwrap();
    assert_eq!(
        next_binary_or_close(&mut socket).await,
        Err(Some(close_code::UPSTREAM_CLOSED))
    );
}

#[tokio::test]
async fn an_upstream_that_refuses_the_connect_is_a_502() {
    // Port 0 is never listening and no other test can ever bind it: the connect fails by
    // construction (`Upstream::parse` refuses it, so the struct is built directly). The previous
    // shape bound a port and dropped it, and a parallel test could take that port in between.
    let core = fake_core(&[("student", Some("student"))]).await;
    let relay = MailRelay::new(RelayConfig {
        upstream: Upstream {
            host: "127.0.0.1".into(),
            port: 0,
        },
        core_url: core,
        internal_secret: INTERNAL.into(),
    });
    let url = serve(Some(relay)).await;
    assert_eq!(
        open(&url("student")).await.err(),
        Some(StatusCode::BAD_GATEWAY)
    );
}

#[tokio::test]
async fn an_idle_connection_ends_with_its_own_code_before_nginx_would() {
    // Below every hop that cuts a silent connection, with a margin: the Cloudflare edge's 100 s
    // and nginx's 120 s (`proxy_read_timeout`, also held by mail-relay-route.test.mjs).
    assert!(
        IDLE_DEADLINE + Duration::from_secs(10) <= Duration::from_secs(100),
        "clearly below the Cloudflare edge's 100 s idle bound"
    );
    let core = fake_core(&[("student", Some("student"))]).await;
    let mut relay = relay_to(&echo_upstream().await, core);
    relay.idle = Duration::from_millis(200);
    let url = serve(Some(relay)).await;
    let mut socket = open(&url("student")).await.unwrap();
    // Traffic moves the deadline on: the echo comes back, then nothing crosses.
    socket
        .send(WsMessage::Binary(vec![1u8; 8].into()))
        .await
        .unwrap();
    assert_eq!(next_binary_or_close(&mut socket).await, Ok(vec![1u8; 8]));
    assert_eq!(
        next_binary_or_close(&mut socket).await,
        Err(Some(close_code::IDLE))
    );
}

#[test]
fn a_socket_tag_joins_the_log_name_only_when_well_formed() {
    let account = "0123456789abcdef";
    assert_eq!(log_name(account, None), "01234567");
    assert_eq!(log_name(account, Some("f3A9k2")), "01234567/f3A9k2");
    assert_eq!(
        log_name(account, Some("0123456789ab")),
        "01234567/0123456789ab"
    );
    // Malformed tags are dropped, never refused: empty, too long, punctuation, a newline (log forging).
    for bad in ["", "0123456789abc", "a/b", "a b", "x\nWARN"] {
        assert_eq!(log_name(account, Some(bad)), "01234567", "tag {bad:?}");
    }
}

// ── Suspension ───────────────────────────────────────────────────────────────────────────────────

/// A state whose relay is on, with its real socket URL builder: the test keeps the state to send the
/// suspension signal exactly as `subscribers.rs` and the catch-up do (`suspendable_sockets`).
async fn serve_state(relay: MailRelay) -> (Arc<AppState>, impl Fn(&str) -> String) {
    let mut state = AppState::new(
        redis::Client::open("redis://127.0.0.1:1/").unwrap(),
        crate::state::DerivedSecrets::for_tests(SECRET),
        crate::access_token::AccessKeys::legacy_for_tests(SECRET),
        PresenceAudience::new(String::new(), String::new(), String::new()),
    );
    state.upgrade_origins = crate::origin::UpgradeOrigins::parse("https://app.example");
    state.mail_relay = Some(Arc::new(relay));
    let state = Arc::new(state);
    let app = Router::new()
        .route("/api/mail/relay", get(mail_relay_handler))
        .with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (state, move |user: &str| {
        format!("ws://{addr}/api/mail/relay?ct={}", token_of(user))
    })
}

/// THE EVENT: an open relay socket of a suspended account ends with 4403 and `ACCOUNT_SUSPENDED`,
/// its entry leaves the registry (so nothing is left to reconnect through), and a neighbour's
/// socket is untouched and still carries bytes.
#[tokio::test]
async fn a_suspended_accounts_relay_socket_is_closed_with_4403_and_a_neighbours_is_not() {
    let core = fake_core(&[("student", Some("student")), ("other", Some("staff"))]).await;
    let (state, url) = serve_state(relay_to(&echo_upstream().await, core)).await;
    let mut suspended = open(&url("student")).await.unwrap();
    let mut neighbour = open(&url("other")).await.unwrap();
    let relay = state.mail_relay.clone().unwrap();
    // Both sockets are registered once the echo proves they are piped.
    for socket in [&mut suspended, &mut neighbour] {
        socket
            .send(WsMessage::Binary(vec![1u8].into()))
            .await
            .unwrap();
        assert_eq!(next_binary_or_close(socket).await.unwrap(), vec![1u8]);
    }
    assert_eq!(relay.sockets.lock().unwrap().len(), 2);

    let ordered = crate::state::close_sockets_of_suspended(&state.suspendable_sockets(), "student");
    assert_eq!(ordered, 1, "only the suspended account's socket is ordered");

    match suspended.next().await {
        Some(Ok(WsMessage::Close(Some(frame)))) => {
            assert_eq!(u16::from(frame.code), crate::state::SUSPENDED_CLOSE_CODE);
            assert_eq!(frame.reason.as_str(), crate::state::SUSPENDED_CLOSE_REASON);
        }
        other => panic!("a suspended account's relay socket must end on its Close, got {other:?}"),
    }
    // The task ended: its place and its registry entry are given back (a proof, not a clock).
    relay.freed.notified().await;
    assert!(
        !relay.sockets.lock().unwrap().contains_key("student:mail"),
        "the ended socket is still registered"
    );
    neighbour
        .send(WsMessage::Binary(vec![2u8].into()))
        .await
        .unwrap();
    assert_eq!(
        next_binary_or_close(&mut neighbour).await.unwrap(),
        vec![2u8]
    );
}

/// THE CATCH-UP: a gateway cut off from Redis missed the event; on its re-subscription it asks
/// core-service which held accounts are suspended, and the mail relay's accounts are among those it
/// holds, so the relay socket is closed with 4403 too.
#[tokio::test]
async fn the_catch_up_closes_the_relay_socket_of_an_account_suspended_while_cut_off() {
    use axum::routing::post;
    let asked: Arc<Mutex<Vec<serde_json::Value>>> = Arc::default();
    let seen = asked.clone();
    let core_app = Router::new().route(
        "/api/internal/users/suspended-among",
        post(move |Json(body): Json<serde_json::Value>| {
            let seen = seen.clone();
            async move {
                seen.lock().unwrap().push(body);
                Json(serde_json::json!({ "suspendedIds": ["student"] }))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let core_addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, core_app).await.unwrap() });

    let core = fake_core(&[("student", Some("student"))]).await;
    let (state, url) = serve_state(relay_to(&echo_upstream().await, core)).await;
    let mut socket = open(&url("student")).await.unwrap();
    socket
        .send(WsMessage::Binary(vec![1u8].into()))
        .await
        .unwrap();
    assert_eq!(next_binary_or_close(&mut socket).await.unwrap(), vec![1u8]);

    let client =
        crate::suspended::CoreSuspensions::new(format!("http://{core_addr}"), INTERNAL.to_string());
    let outcome =
        crate::suspended::close_suspended_held(&state.suspendable_sockets(), &client).await;
    assert!(outcome.complete);
    assert_eq!(outcome.closed, 1);
    assert_eq!(
        asked.lock().unwrap()[0]["userIds"],
        serde_json::json!(["student"]),
        "the relay's account is among the held ones asked about"
    );
    assert_eq!(
        next_binary_or_close(&mut socket).await,
        Err(Some(crate::state::SUSPENDED_CLOSE_CODE))
    );
}
