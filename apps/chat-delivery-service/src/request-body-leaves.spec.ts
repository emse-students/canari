import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODULE_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { defaultMetadataStorage } from 'class-transformer/cjs/storage';
import { ArrayMaxSize, IsArray, IsInt, ValidateNested, getMetadataStorage } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * NO REQUEST BODY MAY FLATTEN TO MORE THAN 1000 JSON LEAVES.
 *
 * The shared host's WAF (CrowdSec AppSec, Coraza) refuses with a 403, before any service sees the
 * request, a body with more than 1000 arguments, each JSON leaf counting as one - an UNPACKED body.
 * The few routes that can legitimately exceed it carry the body as one packed text leaf
 * (`packed-body.ts`, "The packed envelope" in json-body-leaf-budget.md), so their `over` debts are
 * carried by the envelope and measured here AFTER it is unwrapped. A refusal there leaves
 * no line in our logs and the client treats the 403 as retryable, so the loss is silent. The incident,
 * the counting rule and this guard: docs/wiki/infrastructure/request-body-ceiling.md.
 *
 * This file is the SAME in every NestJS app that takes a JSON body (checked by
 * `.github/scripts/tests/request-body-leaves-copies.test.mjs`). It walks the app's own module graph,
 * finds every `@Body()` type and computes from the class-validator / class-transformer metadata the
 * MOST leaves a request that passes validation may carry. An array with no `@ArrayMaxSize`, or an
 * object with no declared shape, is unbounded, and unbounded means unknown: it fails too.
 */

/** The WAF's ceiling on the arguments of one request (see the wiki page above). */
const WAF_BODY_LEAF_LIMIT = 1000;

/**
 * The app's debts, in `request-body-leaves.baseline.json` beside this file (the only part of the guard
 * that differs between apps). A RATCHET, not an allowlist to grow: a finding that is not in it fails,
 * and an entry that no longer matches a finding fails too, so the file can only shrink.
 *  - `exemptProperties`: `Class.property` counted as ZERO leaves, with the reason and the removal date;
 *  - `over`: `Dto` -> `{ leaves, reason }`, a DTO known to exceed the limit (its route carries the
 *    envelope above the budget), with its worst case TODAY:
 *    the count may not grow, and a lower real count must be written back (the debt only shrinks);
 *  - `unbounded`: `Class.property`, an array with no `@ArrayMaxSize` or an object with no declared shape;
 *  - `untyped`: `Controller.handler`, a body that is no DTO class (checked by hand, or not at all).
 */
interface Baseline {
  exemptProperties: Record<string, string>;
  over: Record<string, { leaves: number; reason: string }>;
  unbounded: string[];
  untyped: string[];
}
const BASELINE: Baseline = JSON.parse(
  readFileSync(join(__dirname, 'request-body-leaves.baseline.json'), 'utf8')
) as Baseline;
const EXEMPT = BASELINE.exemptProperties;

type Ctor = { name: string; prototype: object };
type Validation = {
  name: string;
  propertyName: string;
  constraints?: unknown[];
  each?: boolean;
};

/** Worst case of one class: its leaf count and what produced it, or the reasons it is unknown. */
interface Worst {
  leaves: number;
  detail: string;
  unknown: string[];
}

const SCALAR_OBJECTS = new Set<unknown>([String, Number, Boolean, Date]);

/** Every controller class reachable from a module, dynamic modules and forward references included. */
function controllersOf(root: unknown, seen = new Set<unknown>()): Ctor[] {
  const entry = (root as { forwardRef?: () => unknown })?.forwardRef?.() ?? root;
  const dynamic = entry as { module?: unknown; imports?: unknown[]; controllers?: Ctor[] };
  const cls = dynamic?.module ?? entry;
  if (!cls || seen.has(cls)) return [];
  seen.add(cls);
  const imports = [
    ...((Reflect.getMetadata(MODULE_METADATA.IMPORTS, cls as object) as unknown[]) ?? []),
    ...(dynamic.module ? (dynamic.imports ?? []) : []),
  ];
  const own = [
    ...((Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, cls as object) as Ctor[]) ?? []),
    ...(dynamic.module ? (dynamic.controllers ?? []) : []),
  ];
  return [...own, ...imports.flatMap((m) => controllersOf(m, seen))];
}

/** The body types of every handler: `Controller.handler(:data)` -> the class Nest validates against. */
function bodyTypesOf(cls: Ctor): Array<{ where: string; type: unknown }> {
  const out: Array<{ where: string; type: unknown }> = [];
  for (const handler of Object.getOwnPropertyNames(cls.prototype)) {
    const fn = (cls.prototype as Record<string, unknown>)[handler];
    if (handler === 'constructor' || typeof fn !== 'function') continue;
    if (Reflect.getMetadata(PATH_METADATA, fn) === undefined) continue;
    const args: Record<string, { data?: unknown }> =
      Reflect.getMetadata(ROUTE_ARGS_METADATA, cls, handler) ?? {};
    const types: unknown[] = Reflect.getMetadata('design:paramtypes', cls.prototype, handler) ?? [];
    for (const [key, arg] of Object.entries(args)) {
      if (!key.startsWith(`${RouteParamtypes.BODY}:`)) continue;
      const index = Number(key.split(':')[1]);
      const where = `${cls.name}.${handler}${arg.data ? `(${String(arg.data)})` : ''}`;
      out.push({ where, type: arg.data ? undefined : types[index] });
    }
  }
  return out;
}

const validationsOf = (cls: Function): Validation[] =>
  getMetadataStorage().getTargetValidationMetadatas(
    cls,
    null as never,
    false,
    false
  ) as unknown as Validation[];

/** What `design:type` says for a property that is no class worth walking into. */
const OPAQUE_DESIGN_TYPES = new Set<unknown>([Object, Array, Function, Symbol, BigInt, Promise]);

/**
 * The class a property nests: its `@Type()` when there is one, else its `design:type`. A nested DTO
 * with `@ValidateNested()` and no `@Type()` is still validated as that class by the pipe's metadata,
 * and must not be counted as one leaf (an array's `design:type` is `Array`, which names no element).
 */
const nestedTypeOf = (cls: Function, property: string): Function | undefined => {
  const meta = defaultMetadataStorage.findTypeMetadata(cls, property);
  if (meta) return meta.typeFunction() as Function;
  const design = Reflect.getMetadata('design:type', cls.prototype, property) as unknown;
  if (typeof design !== 'function' || OPAQUE_DESIGN_TYPES.has(design)) return undefined;
  return design as Function;
};

/** Every property a class declares to the validator or to the transformer. */
function propertiesOf(cls: Function): Map<string, Validation[]> {
  const byProperty = new Map<string, Validation[]>();
  for (const v of validationsOf(cls)) {
    byProperty.set(v.propertyName, [...(byProperty.get(v.propertyName) ?? []), v]);
  }
  const typed = (
    defaultMetadataStorage as unknown as { _typeMetadatas: Map<Function, Map<string, unknown>> }
  )._typeMetadatas;
  for (let c: Function | null = cls; c && c !== Function.prototype; c = Object.getPrototypeOf(c)) {
    for (const property of typed.get(c)?.keys() ?? []) {
      if (!byProperty.has(property)) byProperty.set(property, []);
    }
  }
  return byProperty;
}

/**
 * The most JSON leaves a validated instance of `cls` can carry. Optional fields count (worst case);
 * containers do not (only leaves are arguments). Anything whose size is not bounded by a declaration
 * is listed in `unknown`, never guessed.
 */
function worstCase(cls: Function, trail: Function[] = []): Worst {
  if (trail.includes(cls)) {
    return { leaves: 0, detail: '', unknown: [`${cls.name} nests itself`] };
  }
  let leaves = 0;
  const parts: string[] = [];
  const unknown: string[] = [];
  for (const [property, rules] of propertiesOf(cls)) {
    const key = `${cls.name}.${property}`;
    if (key in EXEMPT) continue;
    const designType = Reflect.getMetadata('design:type', cls.prototype, property) as unknown;
    const maxSize = rules.find((r) => r.name === 'arrayMaxSize')?.constraints?.[0] as
      | number
      | undefined;
    const isArray =
      designType === Array ||
      rules.some((r) => r.name === 'isArray' || r.name === 'arrayMaxSize' || r.each === true);
    const nested = nestedTypeOf(cls, property);
    let each = 1;
    let what = property;
    if (nested && !SCALAR_OBJECTS.has(nested)) {
      const inner = worstCase(nested, [...trail, cls]);
      unknown.push(...inner.unknown);
      each = inner.leaves;
      what = `${property}{${inner.leaves}}`;
    } else if (!isArray && designType === Object && rules.some((r) => r.name === 'isObject')) {
      unknown.push(`${key} is a free-form object: its size is not declared`);
      continue;
    }
    if (!isArray) {
      leaves += each;
      parts.push(what);
      continue;
    }
    if (maxSize === undefined) {
      unknown.push(`${key} is an array with no @ArrayMaxSize`);
      continue;
    }
    leaves += maxSize * each;
    parts.push(`${property}[${maxSize}]x${each}`);
  }
  return { leaves, detail: parts.join(' + '), unknown };
}

/** The exemptions that name a class or property no body type of the app has. */
function staleExemptions(bodyClasses: Function[]): string[] {
  const seen = new Set<string>();
  const walk = (cls: Function, trail: Function[]) => {
    if (trail.includes(cls)) return;
    for (const [property] of propertiesOf(cls)) {
      seen.add(`${cls.name}.${property}`);
      const nested = nestedTypeOf(cls, property);
      if (nested && !SCALAR_OBJECTS.has(nested)) walk(nested, [...trail, cls]);
    }
  };
  for (const c of bodyClasses) walk(c, []);
  return Object.keys(EXEMPT).filter((k) => !seen.has(k));
}

describe('request bodies stay under the WAF argument ceiling', () => {
  let bodies: Array<{ where: string; type: unknown }>;

  beforeAll(async () => {
    process.env.POSTGRES_URL ??= 'postgres://never-opened.invalid/metadata-only';
    // A variable specifier: a literal one is resolved by tsc, and the apps disagree on module mode.
    const specifier = './app.module';
    const appModule = ((await import(specifier)) as { AppModule: unknown }).AppModule;
    bodies = controllersOf(appModule).flatMap(bodyTypesOf);
  });

  it('control: the walk finds body types, so an empty scan cannot pass', () => {
    expect(bodies.length).toBeGreaterThan(0);
  });

  it('control: a bounded nested array, an unbounded one and a plain field are measured as they are', () => {
    class Item {
      a!: number;
      b!: number;
    }
    IsInt()(Item.prototype, 'a');
    IsInt()(Item.prototype, 'b');

    class Bounded {
      items!: Item[];
      note!: number;
    }
    IsArray()(Bounded.prototype, 'items');
    ArrayMaxSize(250)(Bounded.prototype, 'items');
    ValidateNested({ each: true })(Bounded.prototype, 'items');
    Type(() => Item)(Bounded.prototype, 'items');
    Reflect.defineMetadata('design:type', Array, Bounded.prototype, 'items');
    IsInt()(Bounded.prototype, 'note');
    const ok = worstCase(Bounded);
    expect(ok.leaves).toBe(250 * 2 + 1);
    expect(ok.unknown).toEqual([]);

    class Unbounded {
      items!: Item[];
    }
    IsArray()(Unbounded.prototype, 'items');
    ValidateNested({ each: true })(Unbounded.prototype, 'items');
    Type(() => Item)(Unbounded.prototype, 'items');
    Reflect.defineMetadata('design:type', Array, Unbounded.prototype, 'items');
    expect(worstCase(Unbounded).unknown.join()).toContain('no @ArrayMaxSize');
  });

  it('control: a nested DTO with no @Type() is measured through design:type, not as one leaf', () => {
    class Inner {
      a!: number;
      b!: number;
      c!: number;
    }
    IsInt()(Inner.prototype, 'a');
    IsInt()(Inner.prototype, 'b');
    IsInt()(Inner.prototype, 'c');

    class Outer {
      inner!: Inner;
    }
    ValidateNested()(Outer.prototype, 'inner');
    Reflect.defineMetadata('design:type', Inner, Outer.prototype, 'inner');
    expect(worstCase(Outer).leaves).toBe(3);

    class Dated {
      at!: Date;
    }
    ValidateNested()(Dated.prototype, 'at');
    Reflect.defineMetadata('design:type', Date, Dated.prototype, 'at');
    expect(worstCase(Dated).leaves).toBe(1);
  });

  it('control: an `over` debt that grows or shrinks is flagged, only an equal count passes', () => {
    expect(overDrift(1930, 1930)).toBeNull();
    expect(overDrift(2000, 1930)).toContain('grew');
    expect(overDrift(1500, 1930)).toContain('lower');
  });

  /** A baselined `over` debt may neither grow (a regression) nor linger above its real count. */
  function overDrift(found: number, recorded: number): string | null {
    if (found > recorded) return `grew from ${recorded} to ${found} leaves`;
    if (found < recorded)
      return `shrank to ${found} leaves: lower the recorded count from ${recorded}`;
    return null;
  }

  /** The worst case of each over-limit DTO of the last `findings()` run, by DTO name. */
  const overFound = new Map<string, number>();

  /** Every problem of every body, keyed so the same DTO used by two handlers is one finding. */
  function findings(): Map<string, string> {
    const out = new Map<string, string>();
    overFound.clear();
    for (const { where, type } of bodies) {
      const handler = where.split('(')[0];
      if (where.includes('(')) continue; // @Body('field'): one named value, not a shape
      if (typeof type !== 'function' || type === Object || type === Array) {
        out.set(
          `untyped:${handler}`,
          `${where}: the body has no DTO class, so its size cannot be bounded`
        );
        continue;
      }
      const w = worstCase(type);
      for (const u of w.unknown) {
        const [name] = u.split(' ');
        out.set(`unbounded:${name}`, `${where} (${type.name}): ${u}`);
      }
      if (w.leaves > WAF_BODY_LEAF_LIMIT) {
        overFound.set(type.name, Math.max(w.leaves, overFound.get(type.name) ?? 0));
        out.set(
          `over:${type.name}`,
          `${where}: up to ${w.leaves} JSON leaves, over ${WAF_BODY_LEAF_LIMIT} - ${w.detail}`
        );
      }
    }
    return out;
  }

  const baselined = (key: string): boolean => {
    const [kind, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'over') return name in BASELINE.over;
    return (kind === 'unbounded' ? BASELINE.unbounded : BASELINE.untyped).includes(name);
  };

  it('every body is a DTO whose worst case is bounded and within the limit, or a recorded debt', () => {
    const fresh = [...findings()].filter(([key]) => !baselined(key)).map(([, msg]) => msg);
    expect(fresh).toEqual([]);
  });

  it('a recorded over-limit DTO keeps exactly its recorded worst case', () => {
    findings();
    const drift = Object.entries(BASELINE.over)
      .map(([name]) => [name, overFound.get(name)] as const)
      .filter(([, found]) => found !== undefined)
      .map(
        ([name, found]) => [name, overDrift(found as number, BASELINE.over[name].leaves)] as const
      )
      .filter(([, d]) => d !== null)
      .map(([name, d]) => `${name} ${d}`);
    expect(drift).toEqual([]);
  });

  it('the recorded debts are all still real, so the baseline only shrinks', () => {
    const found = findings();
    const stale = [
      ...Object.keys(BASELINE.over).map((n) => `over:${n}`),
      ...BASELINE.unbounded.map((n) => `unbounded:${n}`),
      ...BASELINE.untyped.map((n) => `untyped:${n}`),
    ].filter((key) => !found.has(key));
    expect(stale).toEqual([]);
  });

  it('every exemption names something a body type still has', () => {
    const classes = bodies.map((b) => b.type).filter((t): t is Function => typeof t === 'function');
    expect(staleExemptions(classes)).toEqual([]);
  });
});
