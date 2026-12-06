## P3 - port call-service to webrtc 0.21 (a rewrite, not a bump)

target: 1.10.0

Dependabot's #4426 (webrtc 0.17.2 to 0.21.2, closed) does not compile. 0.21 is a rewrite of the crate:
the `api`, `ice`, `ice_transport`, `interceptor`, `rtcp` and `sdp` modules are gone, as are
`peer_connection::configuration`, `policy` and `signaling_state`, and `rtp_transceiver::rtp_codec`. The
crate now exposes only `data_channel`, `media_stream`, `peer_connection`, `rtp_transceiver` and
`runtime`. Measured on the PR: 32+ compile errors in the 4084-line `apps/call-service/src/main.rs`
(and 23 in the `relay_path` test), which also fail the Call Service E2E and Test Rust jobs.

Porting the SFU is a native migration: it needs its own plan, the Call Service E2E (coturn, SFU pair,
p2p mesh, SFU group) green, and a reading on devices. Until then `.github/dependabot.yml` ignores
webrtc majors and minors (0.x minors are breaking), so no further red bump PR opens.

Nothing else is urgent: 0.17.2 keeps working. Related, also 1.10.0:
sqlx 0.9 (which would also drop the unused `rsa` lock entry of Dependabot alert 214, dismissed as not compiled) is not planned: a persistence-layer major for a crate that is never built.
