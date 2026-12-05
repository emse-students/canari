#!/usr/bin/env node
/**
 * Asserts that the allowlist deciding what may be DESTROYED matches every name a runner mints, and
 * nothing a person could type.
 *
 * WHY THIS FILE EXISTS. `isGroupDebris` is the most dangerous pure function in the rig: `cleanup.mjs`
 * deletes the groups it names on the server, and `dismiss.mjs` purges the conversations it names on
 * every client. It had no test. It was also already WRONG, twice over, and both faults were found by
 * measuring a store rather than by reading the list - which is not a method that scales to the next
 * one. GRP-5 renames its group to `<name>-R` (grp.mjs:702), so 22 rows sat in W2's store on
 * 2026-08-24 invisible to BOTH sweeps, and the server-side sweep would equally have spared a LIVE
 * `GRP5-*-R` left by a run that died between the rename and its teardown.
 *
 * SO THE TEST BUILDS ITS NAMES THE WAY THE RUNNERS DO, from `mark` and from the same expressions
 * their sources use, rather than from a shape someone believed. A test asserting a pattern I typed
 * would agree with the allowlist for the same wrong reason - the two would be one belief written
 * twice. `mark` is imported; the literal expressions are quoted from the line that mints them, and
 * the line is named so a drift is one grep away.
 *
 * WHAT IT CANNOT SEE. It knows the call sites that existed when it was written - the enumeration is
 * `grep -rn 'createGroup(' --include=*.mjs`, seven sites across four runners. A NEW runner minting a
 * new shape passes here and leaves debris on the rig, exactly as GRP-5's rename did. That is the
 * residual risk, and it is why the allowlist's own header says it is widened by ENUMERATING what the
 * runners mint, never by relaxing a shape.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { groupDebrisRows, isCommunityDebris, isGroupDebris } from '../debris.mjs';
import { mark } from '../marker.mjs';
import { REMOVAL_ROWS } from '../removalrows.mjs';
import { ROW_GROUPS, rowGroupName, rowMessageMark } from '../rowkit.mjs';

const problems = [];
const swept = (name, why) => {
  if (!isGroupDebris(name)) problems.push(`NOT swept but must be: ${name} - ${why}`);
};
const spared = (name, why) => {
  if (isGroupDebris(name)) problems.push(`SWEPT but must not be: ${name} - ${why}`);
};

// ---------------------------------------------------------------- what the runners actually mint

// grp.mjs:185 `mark(`GRP${n}`)` for every check of the phase, 1..10.
for (let n = 1; n <= 10; n++) swept(mark(`GRP${n}`), `grp.mjs withGroup(${n})`);
// grp.mjs:702 renames GRP-5's group to prove a rename is a broadcast. The tombstone keeps the new
// name, so this is the shape that actually lands in a member's store.
swept(`${mark('GRP5')}-R`, 'grp.mjs:702 renameGroup');
// del1.mjs:45 `const run = mark('DEL1'); const NAME = run;`
swept(mark('DEL1'), 'del1.mjs:45');
// read.mjs:735 `READ10-${Date.now().toString(36)}`
swept(`READ10-${Date.now().toString(36)}`, 'read.mjs:735');
// newgroup.mjs:24 default `HEALW2-${Date.now().toString(36)}`
swept(`HEALW2-${Date.now().toString(36)}`, 'newgroup.mjs:24 default');
// heal-w2.mjs:38 `HGRP${Math.random().toString(36).slice(2, 7)}`. FIVE characters almost always -
// and `Math.random()` returning a value whose base-36 form is short gives FEWER, down to one:
// `(0.5).toString(36)` is `0.i`, so the name is `HGRPi`. A band that starts at 4 misses it. The
// value is not reachable on demand, which is exactly why it is asserted here rather than trusted.
for (const tail of ['i', 'ab', 'k7p', 'ktp5w', '0zzzz1'])
  swept(`HGRP${tail}`, `heal-w2.mjs:38 with a ${tail.length}-char random tail`);
// notif17b.mjs:137 `N17B-${mark('G').split('-')[1]}` - the prefix is the row's, the tail is the
// mark's. Built the same way here so a change to `mark` moves both together.
swept(`N17B-${mark('G').split('-')[1]}`, 'notif17b.mjs:137');

// newgroup.mjs `--sandbox <TAG>` -> `SBX${TAG}-${mark('G').split('-')[1]}`, the one shape a hand-made
// throwaway has that a sweep may delete.
swept(`SBXORD-${mark('G').split('-')[1]}`, 'newgroup.mjs --sandbox ORD');
swept(`SBX7-${mark('G').split('-')[1]}`, 'newgroup.mjs --sandbox 7');
// mlsrow.mjs `mintRowGroup` -> `rowGroupName(rowId)` (rowkit.mjs), one per 1.4.1 row group, built by
// the minting expression itself. The row's MESSAGE markers must stay out (a preview is not a group).
for (const g of ROW_GROUPS) swept(rowGroupName(`${g}-1`), `mlsrow.mjs mintRowGroup for ${g}-1`);
swept(rowGroupName('FLOOR-12'), 'a two-digit row number');
spared(rowMessageMark('FLOOR-1', 'A'), 'a 1.4.1 row MESSAGE marker, never a group name');
spared(rowMessageMark('CC-3', 'B'), 'idem');
spared(`FLOOR-${Date.now().toString(36)}`, 'the row id with its dash is not a minted group');

// ------------------------------------------------- and the blind spot that let N17B in, closed
//
// THE HEADER ABOVE CALLED THIS THE RESIDUAL RISK AND IT CAME TRUE. The enumeration was "seven sites
// across four runners", written by hand; by 2026-09-08 it was eleven sites across SEVEN, and the two
// that arrived in between - `healrevoke.mjs` and `notif17b.mjs` - were never checked against the
// allowlist. `healrevoke` happened to reuse `HGRP`, so it was covered by luck. `notif17b` was not,
// and three of its groups were alive on the estate, spared by both sweeps.
//
// A LIST OF FILES CANNOT SAY WHAT A NEW RUNNER MINTS, so this does not try. It asserts only that the
// set of files calling `createGroup(` is the set someone has looked at - and REFUSES when it is not,
// naming the file and what to do. That is the gate the allowlist's own rule needs: "widened by
// ENUMERATING what the runners mint, never by relaxing a shape" is an instruction to a person, and
// an instruction nothing enforces is one a hurried session skips.
const MINTERS = new Set([
  'archive/del.mjs', // mark(`DEL${n}`)          -> /^DEL\d*-.../
  'archive/del1.mjs', // mark('DEL1')             -> /^DEL\d*-.../
  'archive/grp.mjs', // mark(`GRP${n}`), + `-R`  -> /^GRP\d+-...(-R)?$/
  'archive/healrevoke.mjs', // debrisName() = HGRP<tail>  -> /^HGRP.../
  'archive/notif17b.mjs', // N17B-<mark tail>         -> /^N17B-.../
  'archive/read.mjs', // READ10-<base36>          -> /^READ10-.../
  'newgroup.mjs', // HEALW2-<base36>, or --name (a person's, deliberately unswept)
  'campaign-fixtures.mjs', // campaign-g2/-g4/-big: EQUIPMENT, deliberately unswept (spared below)
  'mlsrow.mjs', // rowGroupName(rowId) = FLOOR2-<tail> -> /^(FLOOR|CC|...)\d+-.../
]);
// `groupnav.mjs` DEFINES it and `atoms.mjs` re-exports it; neither names a group. This file quotes
// the call in its own message.
const SKIP = new Set(['groupnav.mjs', 'atoms.mjs', 'archive/debris-selftest.mjs']);
const HERE = new URL('../', import.meta.url);
const found = new Set();
const walk = (dir, prefix = '') => {
  for (const e of readdirSync(new URL(dir, HERE), { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'fixtures') continue;
    const rel = prefix + e.name;
    if (e.isDirectory()) walk(`${dir}${e.name}/`, `${rel}/`);
    else if (e.name.endsWith('.mjs') && !SKIP.has(rel)) {
      // PER LINE, AND COMMENTS DO NOT COUNT. A whole-file `includes` accused `atoms.mjs`, which only
      // re-exports the symbol, and `debris.mjs`, whose new comment names it - two files that mint
      // nothing. A destructive gate that cries wolf gets switched off, so it reads what a call looks
      // like: the token followed by `(`, on a line that is not a comment or a JSDoc continuation.
      const lines = readFileSync(new URL(`${dir}${e.name}`, HERE), 'utf8').split('\n');
      if (lines.some((l) => /createGroup\(/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l))) found.add(rel);
    }
  }
};
walk('');
for (const f of found)
  if (!MINTERS.has(f))
    problems.push(
      `${f} calls createGroup( and is not enumerated in debris-selftest.mjs - read the name it ` +
        'mints, add a `swept(...)` case built from that expression, and widen GROUP_DEBRIS if the ' +
        'shape is new. Do NOT relax an existing pattern to cover it.'
    );
for (const f of MINTERS)
  if (!found.has(f))
    problems.push(`${f} is enumerated as a group minter but no longer calls createGroup( - drop it`);

// ---------------------------------------------------------------- what must survive a sweep

spared('Projet Canari', 'a group a person made');
// THE CAMPAIGN'S FIXTURE GROUPS (R5) are equipment every row stands on, never debris.
for (const g of ['campaign-g2', 'campaign-g4', 'campaign-big']) spared(g, 'campaign-fixtures.mjs fixture');
spared('Famille', 'a group a person made');
spared('canari', 'a lowercase word, not a stamp');
spared('GRP', 'the bare prefix names no run');
spared('DEL1', 'a stamp is a prefix AND a mark; the prefix alone is not one');
spared('HGRP', 'same - the random tail is what makes it a run');
spared('READ10', 'same');
// THE ONE THAT WOULD HAVE BEEN DELETED BY A CARELESS WIDENING. `GRPBEF-<mark>` is a MESSAGE marker
// (grp.mjs:550), not a group name - it appears as a sidebar PREVIEW, which is how it was first seen.
// Relaxing `GRP\d+` to `GRP\w+` to "catch more debris" would make this eligible, and the row it
// would then delete is the CONVERSATION whose last message happens to be that marker.
spared(`GRPBEF-${Date.now().toString(36)}`, 'a message marker, never a group name');
spared(`GRPAFT-${Date.now().toString(36)}`, 'idem, grp.mjs:562');
spared(`GRPCHURN-${Date.now().toString(36)}`, 'idem, grp.mjs:903');
// Case matters: a stamp is upper-case by construction, so a lower-case near-miss is a person's.
spared(`grp5-${Date.now().toString(36)}`, 'lower case is not a stamp');
// A trailing segment the runners never mint. `-R` is enumerated; anything else is not ours to touch.
spared(`${mark('GRP5')}-X`, 'no runner mints -X');
spared(`${mark('GRP5')}-R-R`, 'nor a doubled rename');
// `newgroup.mjs --name <anything>` lets an operator create a group by hand, deliberately outside
// every pattern here. A name given on a command line is a person's name for it.
spared('HEAL manual check', 'an operator-supplied --name');
// THE TWO THE 2026-10-06 PHONE PASS LEFT: three letters and four digits, made by hand with --name. They
// are NOT swept and must not become so - that shape is one a person types. `--sandbox` is the way out.
spared('ORD7496', 'a hand-made --name; no runner mints it');
spared('ORE0185', 'idem');
spared('SBXORD', 'the sandbox prefix without a run mark names no run');
spared('sbxord-k7p2a', 'lower case is not a stamp');
spared(`SBXORD-${Date.now().toString(36)}-X`, 'no runner mints a trailing segment');

// ---------------------------------------------------------------- communities (`isCommunityDebris`)
const communitySwept = (name, why) => {
  if (!isCommunityDebris(name)) problems.push(`community NOT swept but must be: ${name} - ${why}`);
};
const communitySpared = (name, why) => {
  if (isCommunityDebris(name)) problems.push(`community SWEPT but must not be: ${name} - ${why}`);
};
// The salon runner (`archive/salon.mjs`) mints its community as `rowGroupName(id)`, one per run.
for (const row of ['RM-4', 'RM-4b', 'RM-5', 'RM-6', 'RM-8']) communitySwept(rowGroupName(row), `salon.mjs rowGroupName('${row}')`);
// The removal rows (`archive/removals.mjs`): `RM <row id without hyphens, ten letters>-<tail>`.
for (const row of Object.keys(REMOVAL_ROWS)) communitySwept(`RM ${mark(row.replace(/-/g, '').slice(0, 10))}`, `removals.mjs for ${row}`);
communitySpared(`RM ${mark('SOMETHINGE')}`, 'a stem no removal row mints');
communitySpared('RM SALONREVOK', 'the stem without a run tail names no run');
// The COMM checks' venues, one with its arm.
communitySwept(`C8 ${mark('COMM8')}`, 'the COMM venue shape');
communitySwept(`C12 shared ${mark('COMM12')}`, "COMM-12's arm between the two");
// CONTROLS: the shared venue, a person's community, and a row prefix that mints no community.
communitySpared('Canari Test Venue', 'the shared venue is never deleted');
communitySpared('Le réseau des Marteaux', "a person's community");
communitySpared('RM4', 'the prefix without a run tail names no run');
communitySpared(rowGroupName('ADM-1'), 'ADM mints groups, never communities');
communitySpared(`rm4-${Date.now().toString(36)}`, 'lower case is not a stamp');
communitySpared(`RM4bb-${Date.now().toString(36)}`, 'one sibling letter, never two');

// ---------------------------------------------------------------- the sweep chooses by the LEDGER's ids, not by name
// Sealed names: the server's name column is NULL, so the old name filter swept nothing and said "clean".
{
  const throwaway = rowGroupName('ADM-1');
  const entries = [
    { kind: 'group', id: 'g-owned', name: throwaway },
    { kind: 'group', id: 'g-shape', name: 'Le groupe de la promo' },
    { kind: 'group', id: null, name: throwaway },
  ];
  const live = [
    { id: 'g-owned', name: null },
    { id: 'g-shape', name: null },
    { id: 'g-person', name: null },
    { id: 'g-renamed', name: 'someone renamed it' },
  ];
  const r = groupDebrisRows(live, [...entries, { kind: 'group', id: 'g-renamed', name: throwaway }]);
  const ids = (a) => a.map((x) => x.id).join(',');
  if (ids(r.take) !== 'g-owned') problems.push(`a sealed ledger-owned throwaway must be taken alone, got [${ids(r.take)}]`);
  if (r.take[0]?.name !== throwaway) problems.push("the name a sweep types is the ledger's");
  if (ids(r.shapeless) !== 'g-shape,g-renamed') problems.push(`owned but not a throwaway shape (or a name the server contradicts) is LEFT and said, got [${ids(r.shapeless)}]`);
  if (ids(r.unowned) !== 'g-person') problems.push(`a group nobody recorded is a person's, got [${ids(r.unowned)}]`);
  if (groupDebrisRows(live, []).take.length !== 0) problems.push('an empty ledger allows nothing');
}

if (problems.length) {
  for (const p of problems) console.error(`  FAIL ${p}`);
  console.error(`\n${problems.length} allowlist disagreement(s) - a destructive predicate is wrong`);
  process.exit(1);
}

console.log('ok   every minted shape is swept; every human and marker shape is spared');
console.log('all good');
