import type { VssReferents } from '$lib/wasm/mls_wasm.js';
import { Log } from '$lib/utils/Log';
import { readScheme } from './anonymousApi';
import { readSignedDocument, type SchemeDocument } from './document';
import { dispositifHex, judged, vssEngine, VssError } from './engine';
import { SCHEME_PINS } from './pins';

/** A referent's phone. */
interface ReferentDevice {
  id: string;
  platform: number;
}

/** Somebody who reads reports. */
export interface Referent {
  account: string;
  /** The salaried referent: never excluded, so a report always has a reader. */
  root: boolean;
  confirmed: boolean;
  devices: ReferentDevice[];
}

/** A scheme as this device judged it: nothing here is taken from the server on trust. */
export interface Scheme {
  id: string;
  name: string;
  creator: string;
  /** Its first signed entry says so: a banner, and no real report. */
  demonstration: boolean;
  referents: VssReferents;
  people: Referent[];
  /** The document to file under, and its hash; null before the referents publish one. */
  form: { hash: string; document: SchemeDocument } | null;
}

/**
 * Reads a scheme and judges its signed chain.
 *
 * @param held the same scheme as this screen read it before: the new chain must go on from it, or a server
 *   could bring back somebody who left.
 * @throws VssError when the chain is broken or not the pinned one, when no pin vouches for a scheme
 *   that is no demonstration, or when the document is not the one signed.
 */
export async function loadScheme(id: string, held?: Scheme | null): Promise<Scheme> {
  const [engine, answer] = await Promise.all([vssEngine(), readScheme(id)]);
  const referents = judged(() => engine.VssReferents.replay(dispositifHex(id), answer.chain));
  const demonstration = referents.is_demonstration();
  if (held) judged(() => referents.check_continues(held.referents));
  const pin = SCHEME_PINS[id.toLowerCase()];
  if (pin) judged(() => referents.check_pin(pin.genesis, pin.length, pin.hash));
  else if (!demonstration) {
    Log.d('VSS', 'a scheme no pin of this release vouches for: not open to deposits here');
    throw new VssError('not-pinned');
  }
  const hash = referents.form();
  if (hash !== undefined && answer.document === null) throw new VssError('document');
  const people = referents.list() as Referent[];
  Log.d('VSS', `scheme judged: ${referents.length()} entries, ${people.length} in post`);
  return {
    id,
    name: referents.name(),
    creator: referents.creator(),
    demonstration,
    referents,
    people,
    form:
      hash === undefined
        ? null
        : { hash, document: await readSignedDocument(answer.document!, hash) },
  };
}

/** A phone that would not read, though its owner is not excluded. */
export interface BlockedPhone extends ReferentDevice {
  account: string;
}

/**
 * The phones an exclusion blocks without naming their owner: an excluded person is the only one who
 * brought them. The depositor is asked about each of THESE, and about no other: one kept for nothing
 * would survive a later exclusion of whoever brought it.
 *
 * @param readers the devices that read once the exclusion is applied, nothing being kept.
 */
export function phonesBlocked(
  people: readonly Referent[],
  excluded: readonly string[],
  readers: readonly string[]
): BlockedPhone[] {
  return people
    .filter((person) => !excluded.includes(person.account))
    .flatMap((person) => person.devices.map((device) => ({ ...device, account: person.account })))
    .filter((phone) => !readers.includes(phone.id));
}

/** The people behind a list of devices, in the chain's order. */
export function peopleReading(people: readonly Referent[], readers: readonly string[]): Referent[] {
  return people.filter((person) => person.devices.some((device) => readers.includes(device.id)));
}
