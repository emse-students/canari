## P2 - Mail relay: the upstream name does not resolve for the first minutes after a deploy (502)

target: 1.12.4

Production measurement (read-only, 2026-12-23 13:52Z to 13:57Z, 1.12.2 deploy): 8 `[mail-relay] ... connect to <upstream> FAILED: failed to lookup address information: Name or service not known - 502` lines, the first at 13:52:18Z (the container's start) and the last at 13:57:05Z, with gaps growing like a client backoff; after that every connect succeeded. So the relay accepts sockets before the container can resolve the upstream name, and a person opening Mail in that window sees a 502. That is noise AND a user-visible failure at every deploy.

What the code says: `mail_relay.rs` resolves the name at EVERY connect (`TcpStream::connect((host, port))`, getaddrinfo through the container's resolver), nothing is cached, and the compose healthcheck (`/api/health`) does not touch resolution, so the replica joins the `frontend:3000` rotation (`canari.deploy.replace: overlap`) as soon as it answers health. No `dns:` is set on the service in either compose file.

**Not named yet**: why the container's resolver cannot answer an EXTERNAL name for about five minutes after its start (Docker's embedded resolver forwarding to the host while the host or the network settles, versus a rotation that reaches the replica too early). **Build:** (1) read the 1.12.3 deploy's gateway lines and the container's `/etc/resolv.conf` at start to tell the two; (2) tie readiness to what the replica needs, e.g. a health route that resolves the upstream once when the relay is on, so the rotation waits, never a retry loop in the relay. Delete this entry when a deploy shows zero such lines.
