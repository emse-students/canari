#!/usr/bin/env bun
/**
 * ONE MACHINE-WIDE SLOT FOR THE CHECKS THAT USE EVERY CORE.
 *
 * Every git hook on this machine runs its checks in its own worktree, and several sessions push at
 * once. Each `vitest` sizes its pool from the cores (`availableParallelism() - 1`, 15 here) and
 * knows nothing of the others, so five concurrent pushes put five suites, a cargo build and a
 * `svelte-check` on 16 cores: measured 2026-11-22, a run queue of 69 to 92 threads, paging at
 * 4,000 to 27,000 pages a second, and tests that take 16 ms of CPU failing vitest's 5 s wall-clock
 * deadline. The deadline was measuring the machine. This slot is what bounds the machine: a check
 * that uses every core waits for the one already running, and starts on a machine it has to itself
 * (docs/wiki/test-suite-reform.md, the sixth load reading).
 *
 * TWO HOLDERS ON A MACHINE THAT CAN TAKE IT (owner, 2026-12-16: with ten worktrees pushing, one slot
 * meant a wait of up to two hours). The capacity is derived from the cores and the RAM by
 * `lib/slot-capacity.mjs` (16 cores and 31 GiB here: two), each slot is its own address, and a
 * waiter listens on every address, then waits for the FIRST holder to go.
 *
 * THERE IS NO QUEUE: when a holder goes, every waiter tries to listen and the first to bind wins,
 * so a push can be overtaken at each of its heavy checks. What the slot guarantees is AT MOST
 * <capacity> holders at a time, which is what bounds the load; an order was not worth a queue's state.
 *
 * NO CLOCK ENDS A HOLD. A holder that hangs keeps the slot until it exits, so every waiter prints
 * the holder's pid and start time and the way out: `kill <pid>`, after which the system frees the
 * address. The slot assumes ONE trust domain (one user's sessions): anything that can listen on the
 * address can hold it.
 *
 * THE SLOT IS A LISTENING SOCKET, NOT A FILE. The kernel gives one address to one listener and
 * takes it back when that process dies, however it dies, so there is no stale lock to detect and no
 * clock deciding that one is stale. A waiter connects to the holder and waits for the connection
 * to CLOSE - an event, not a poll - then tries again. Windows: a named pipe; Linux: an abstract
 * socket; macOS has neither, so a socket file whose only stale case (a holder killed outright) is
 * recognised by a refused connection, the one fact that says nobody listens.
 *
 * Usage, from bash (`local-ci.sh` `run_check` is the caller):
 *   coproc SLOT { exec bun .github/scripts/machine-slot.mjs <label>; }
 *   read -r granted <&"${SLOT[0]}"     # one line, `granted`, once the slot is held
 *   ... the check ...
 *   exec {SLOT[1]}>&-                   # end of stdin releases it; so does the caller dying
 *
 * Status lines (who it waits for, how long it waited) go to stderr, which is the terminal.
 * CANARI_MACHINE_SLOT_NAME names another slot (the self-test uses a private one);
 * CANARI_MACHINE_SLOT_CAPACITY overrides the derived capacity.
 */
import net from 'node:net';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { unlinkSync } from 'node:fs';
import { slotCapacity, slotNames } from './lib/slot-capacity.mjs';

const label = process.argv[2] || 'unnamed check';
const say = (line) => process.stderr.write(`machine-slot: ${line}\n`);

/** The addresses every checkout on this machine agrees on, one per slot (a self-test names its own). */
function slotAddresses() {
  const name = process.env.CANARI_MACHINE_SLOT_NAME || 'canari-machine-slot';
  let capacity;
  try {
    capacity = slotCapacity({
      cores: availableParallelism(),
      totalMemBytes: totalmem(),
      env: process.env,
    });
  } catch (e) {
    say(e.message);
    process.exit(2);
  }
  return slotNames(name, capacity).map((n) => {
    if (process.platform === 'win32') return `\\\\.\\pipe\\${n}`;
    if (process.platform === 'linux') return `\0${n}`;
    return join(tmpdir(), `${n}.sock`);
  });
}

const addresses = slotAddresses();
const since = Date.now();
/** Who holds each slot, said once per holder rather than once per retry. */
const announced = new Map();

/** Holds the slot until stdin ends, telling each waiter who holds it. */
function hold(server) {
  const waited = Math.round((Date.now() - since) / 1000);
  if (waited > 0) say(`${label} took a slot after waiting ${waited}s (${addresses.length} slots)`);
  process.stdout.write('granted\n');
  const release = () => {
    server.close();
    process.exit(0);
  };
  process.stdin.on('end', release);
  process.stdin.on('close', release);
  process.stdin.resume();
}

/**
 * Waits for the FIRST of the holders to go, then tries again. One connection per slot: each
 * holder's close is an event, and the earliest one is the slot that freed.
 */
function waitForHolder() {
  const conns = [];
  let settled = false;
  const retry = () => {
    if (settled) return;
    settled = true;
    for (const c of conns) c.destroy();
    acquire();
  };
  for (const address of addresses) {
    const conn = net.connect(address);
    conns.push(conn);
    let holder = '';
    conn.on('data', (chunk) => {
      holder += String(chunk);
      const line = holder.split('\n')[0];
      if (holder.includes('\n') && announced.get(address) !== line) {
        announced.set(address, line);
        const pid = /pid (\d+)/.exec(line)?.[1] ?? '<pid>';
        // A Windows pid, which Git Bash's `kill` does not take: PowerShell's Stop-Process does.
        const way = process.platform === 'win32' ? `Stop-Process -Id ${pid}` : `kill ${pid}`;
        say(
          `${label} waits for ${line}. No clock ends a hold: if it hangs, \`${way}\` frees it`,
        );
      }
    });
    conn.on('close', (hadError) => {
      if (!hadError) retry();
    });
    conn.on('error', (e) => {
      // The holder left between our refused listen and this connect: the address is free again. A
      // named pipe with no listener answers ENOENT, an abstract socket ECONNREFUSED.
      const fileBacked = !address.startsWith('\0') && process.platform !== 'win32';
      if (e.code === 'ENOENT' || (e.code === 'ECONNREFUSED' && !fileBacked)) return retry();
      // A socket FILE nobody listens on: its holder was killed before it could remove it. Only the
      // file-backed address (macOS) can leave one; the pipe and the abstract socket vanish with it.
      if (e.code === 'ECONNREFUSED') {
        say(`${label} found a slot file nobody listens on (a holder killed outright) and removes it`);
        try {
          unlinkSync(address);
        } catch (unlinkError) {
          say(`could not remove ${address}: ${unlinkError.message}`);
        }
        return retry();
      }
      say(`cannot reach the holder of ${address}: ${e.code} ${e.message}`);
      process.exit(2);
    });
  }
}

/** When this process took its slot, told to every waiter. */
let heldSince = '';

/** Tries the slots in order; the first free one is held, all busy means wait for the first to go. */
function acquire(index = 0) {
  if (index >= addresses.length) return waitForHolder();
  const address = addresses[index];
  // The connection stays OPEN: its close, when this process exits, is the waiter's signal.
  const server = net.createServer((conn) => {
    conn.write(`${label} (pid ${process.pid}, holding since ${heldSince}, ${process.cwd()})\n`);
    // A waiter that went away (its push was cancelled): nothing here depends on it.
    conn.on('error', (e) => say(`a waiter left (${e.code})`));
  });
  server.once('error', (e) => {
    if (e.code === 'EADDRINUSE') return acquire(index + 1);
    say(`cannot listen on ${address}: ${e.code} ${e.message}`);
    process.exit(2);
  });
  server.listen(address, () => {
    heldSince = new Date().toISOString();
    hold(server);
  });
}

acquire();
