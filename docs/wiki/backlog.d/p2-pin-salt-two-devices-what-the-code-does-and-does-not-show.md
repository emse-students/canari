## Reading owed - PIN reset attempt fence: a reset whose answer was lost, settled on a phone (2026-11-20)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The PIN-gate audit of 2026-11-20 (row 19) reported a "ping-pong" of the PIN salt between two devices; read in the code, that loop does not exist (the salt changes only when `pin-reset` deletes the verifier). The two adjacent races the reading found are built: the first `GET pin-salt` mint is idempotent and the first `pin-check` is one conditional write (#3909), and each reset is an ATTEMPT the client names and the server keeps the fate of (`pin_reset_attempt`, migration 060, #4373), a settle fencing it before it reads the salt ([auth](../frontend/modules/auth.md#the-attempt-fence-2026-12-02)).

**Owed, one reading on dev (lead, bench phone):** a forgot-PIN reset with the network cut during the POST, then a sign-in that settles it (`[PIN_RESET] fence of an attempt` in the delivery log).
