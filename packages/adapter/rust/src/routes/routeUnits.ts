/**
 * A unit for each route a pack's route table serves: the function the
 * route runs, bound to its method and path, with what its parameters take
 * from the request and a branch for each response.
 *
 * A route whose handler isn't a function suss reads is a unit announced
 * where it is registered, and one whose path didn't read has no path and
 * says why. So is a link of the router that no role of the table reads,
 * since it may serve routes of its own.
 */

import { restBinding } from "@suss/behavioral-ir";
import { spanOfKey } from "@suss/resolution";

import { implTypeOf } from "../clients/functionNames.js";
import { rustNodeAt } from "../factSource.js";
import { rustRouteSets } from "../pack.js";
import { FUNCTION_TYPES, firstLineOf, lastLineOf } from "../paths/syntax.js";
import { rustResponseBranches } from "../responses/branches.js";
import { ResponsesSent } from "../responses/sent.js";
import {
  extractedParameters,
  rawParameters,
  refusalBranches,
} from "./extractors.js";
import { layerReferences } from "./layers.js";
import { pathParametersOf, routePathOf } from "./paths.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  CallOps,
  EntrySource,
  RawCodeStructure,
  RouteOutcome,
  RouteTableDeclaration,
  ValueOps,
} from "@suss/extractor";
import type { PackTallies } from "@suss/recognize/ops";
import type { RustPack, RustPackFile, RustRouteSet } from "../pack.js";
import type { RustNode } from "../parser.js";
import type { RustRun } from "../paths/bodyPaths.js";

export interface RustRouteUnit {
  readonly pack: RustPack;
  readonly structure: RawCodeStructure;
  /** The function the route runs, or null for a unit announced where the route is registered. */
  readonly fn: RustNode | null;
}

export interface RustRouteUnits {
  readonly units: readonly RustRouteUnit[];
  /** What each pack serves beside its routes, by the pack's name, to write on its routes' summaries. */
  readonly servedBeside: ReadonlyMap<string, readonly ServedBesideEntry[]>;
}

type Unread = Extract<RouteOutcome, { kind: "unread" }>;
type Reason = Unread["reason"];

/** The path a `route` states is a scope to the table, so a route's own path and a nested router's give the same reason. */
const PATH_UNREAD =
  "the path of the route, or of a router it is nested under, isn't a string suss could read";

/** Why a route has no path, for the reasons a router built as a chain can have. */
const UNREAD: Partial<Record<Reason, string>> = {
  pathUnread: PATH_UNREAD,
  prefixUnread: PATH_UNREAD,
  mountUnread: PATH_UNREAD,
  unreached:
    "suss read no code that serves the router this route is registered on, or that nests it in one that is served",
  unlistedLoop:
    "the router this route is registered on isn't nested by name, and a loop suss couldn't list may nest it",
  rivalledMount:
    "the router this route is registered on is nested in a function, and a loop suss couldn't list may nest another in its place",
  cycle: "the routers above this route nest one another in a loop",
};

const NO_PATH = "so the binding has no path and doesn't pair with anything";

/** What building the units of one pack needs. */
interface Building {
  readonly pack: RustPack;
  readonly run: RustRun;
  readonly sent: ResponsesSent | null;
  readonly shownPath: (file: string) => string;
}

/** The route units the packs' tables find over the files of a run, and what each pack serves beside them. */
export function rustRouteUnits(
  files: readonly RustPackFile[],
  packs: readonly RustPack[],
  run: RustRun,
  tallies?: PackTallies,
): RustRouteUnits {
  const shipped = files.filter(({ parsed }) => parsed.testCode === null);
  const shown = new Map(
    files.map(({ parsed, displayPath }) => [parsed.path, displayPath]),
  );
  const units: RustRouteUnit[] = [];
  const servedBeside = new Map<string, ServedBesideEntry[]>();
  for (const pack of packs) {
    const building: Building = {
      pack,
      run,
      sent:
        pack.responses === undefined
          ? null
          : new ResponsesSent(run.db, pack.responses),
      shownPath: (file) => shown.get(file) ?? file,
    };
    const beside: ServedBesideEntry[] = [];
    for (const read of rustRouteSets(shipped, [pack], run.db, tallies)) {
      units.push(
        ...read.set.outcomes.flatMap(
          (outcome) => unitOf(outcome, read.pattern.table, building) ?? [],
        ),
      );
      beside.push(...besideRoutes(read, building));
    }
    servedBeside.set(pack.name, beside);
  }
  return { units, servedBeside };
}

/** The one method an entry serves when its role says so, `GET` for `get(list)`. An entry with an unread path has no other place to give it. */
function methodOfEntry(
  entry: EntrySource,
  { roles }: RouteTableDeclaration,
): string | null {
  const call = callOf(entry);
  const name = call?.method() ?? call?.calleeText().split("::").at(-1);
  const role = name === undefined ? undefined : roles[name];
  return role?.role === "serves" &&
    Array.isArray(role.methods) &&
    role.methods.length === 1
    ? (role.methods[0] ?? null)
    : null;
}

/** The call an entry is, or null for one written another way. */
function callOf(entry: EntrySource): CallOps | null {
  return entry.form === "call" ? entry.call : null;
}

function unitOf(
  outcome: RouteOutcome,
  table: RouteTableDeclaration,
  building: Building,
): RustRouteUnit | null {
  const unit = unitWithoutLayers(outcome, table, building);
  const { pack, run, shownPath } = building;
  const layers = "wrappers" in outcome ? (outcome.wrappers ?? []) : [];
  const wrappers = layerReferences(layers, pack, run.db, shownPath);
  return unit === null || wrappers.length === 0
    ? unit
    : { ...unit, structure: { ...unit.structure, wrappers } };
}

function unitWithoutLayers(
  outcome: RouteOutcome,
  table: RouteTableDeclaration,
  building: Building,
): RustRouteUnit | null {
  if (outcome.kind === "route") {
    const { method, path, handler, doubt } = outcome;
    const at = { method, path, isInDoubt: doubt !== undefined };
    return handlerUnit(handler, at, building);
  }

  if ("link" in outcome) {
    const name = outcome.link.method() ?? outcome.link.calleeText();
    if (building.pack.fallbacks?.includes(name) === true) {
      return null;
    }
    const why = `suss doesn't read \`${name}\`, which may serve routes of its own`;
    return announcedUnit(
      outcome.link.site?.(),
      name,
      { method: null, why },
      building,
    );
  }
  const why =
    UNREAD[outcome.reason] ?? "suss couldn't read how the route is registered";
  if ("handler" in outcome) {
    const method = methodOfEntry(outcome.entry, table);
    return handlerUnit(outcome.handler, { method, why }, building);
  }
  const written = "value" in outcome ? outcome.value : callOf(outcome.entry);
  return announcedUnit(
    written?.site?.(),
    "route",
    { method: null, why },
    building,
  );
}

/** Where a route is served, or why that isn't known. */
type ServedAt =
  | {
      readonly method: string;
      readonly path: string;
      /** Whether a router that suss couldn't follow may put more in front of the path. */
      readonly isInDoubt: boolean;
    }
  | { readonly method: string | null; readonly why: string };

const MAYBE_NESTED = {
  why: "suss found no code that serves or nests the router this route is registered on, and it couldn't follow every router the project nests, so the path may be missing a prefix",
  missingPrefix: true,
};

/** The binding of a route, and the reason it has no path or may have the wrong one. */
function boundAt(
  at: ServedAt,
  { pack }: Building,
): Pick<
  RawCodeStructure,
  "boundaryBinding" | "unreadBinding" | "uncertainPath"
> {
  return {
    boundaryBinding: restBinding({
      transport: pack.protocol,
      method: at.method,
      path: "path" in at ? routePathOf(at.path) : null,
      recognition: pack.name,
    }),
    ...("path" in at ? {} : { unreadBinding: `${at.why}, ${NO_PATH}` }),
    ...("path" in at && at.isInDoubt ? { uncertainPath: MAYBE_NESTED } : {}),
  };
}

const EMPTY = {
  parameters: [],
  branches: [],
  dependencyCalls: [],
  declaredContract: null,
} satisfies Partial<RawCodeStructure>;

/** A node with the file it is in. */
interface Placed {
  readonly node: RustNode;
  readonly file: string;
}

function placedAt(site: string | undefined, db: Database): Placed | null {
  const file = site === undefined ? undefined : spanOfKey(site)?.file;
  const node = site === undefined ? null : rustNodeAt(db, site);
  return node === null || file === undefined ? null : { node, file };
}

/** The function a handler value runs: a closure written in place, or what its name or the call that makes it comes to. */
function handlerFunction(value: ValueOps, db: Database): Placed | null {
  const placed = placedAt(value.function?.()?.site?.() ?? value.site?.(), db);
  return placed !== null && FUNCTION_TYPES.has(placed.node.type)
    ? placed
    : null;
}

function handlerUnit(
  handler: ValueOps,
  at: ServedAt,
  building: Building,
): RustRouteUnit | null {
  const { pack, run, sent, shownPath } = building;
  const written = handler.source?.() ?? "handler";
  const placed = handlerFunction(handler, run.db);
  if (placed === null) {
    return announcedUnit(handler.site?.(), written, at, building);
  }
  const { node: fn, file } = placed;
  const extracted = extractedParameters(fn, pack.extractors ?? [], run.db);
  const name = fn.childForFieldName("name")?.text ?? null;
  return {
    pack,
    fn,
    structure: {
      ...EMPTY,
      ...boundAt(at, building),
      identity: {
        name: name ?? labelOf(at, written),
        ...(name === null ? { nameKind: "label" as const } : {}),
        kind: "handler",
        file: shownPath(file),
        range: { start: firstLineOf(fn), end: lastLineOf(fn) },
        span: { start: fn.startIndex, end: fn.endIndex },
        exportName: name,
        exportPath: name === null ? null : exportPathOf(fn, name),
      },
      parameters: rawParameters(
        extracted,
        "path" in at ? pathParametersOf(at.path) : [],
      ),
      branches: [
        ...refusalBranches(extracted, at.method),
        ...(sent === null ? [] : rustResponseBranches(fn, file, run, sent)),
      ],
      bodyContent: "statements",
    },
  };
}

/** What to call a closure, which has no name: the route it serves. */
function labelOf(at: ServedAt, written: string): string {
  return "path" in at ? `${at.method} ${at.path}` : written;
}

/** A function's name, after the type whose impl block it is in. */
function exportPathOf(fn: RustNode, name: string): string[] {
  const type = implTypeOf(fn);
  return type === null ? [name] : [type, name];
}

/** A unit where a route or a link is written, for one whose handler suss doesn't read. */
function announcedUnit(
  site: string | undefined,
  label: string,
  at: ServedAt,
  building: Building,
): RustRouteUnit | null {
  const { pack, run, shownPath } = building;
  const placed = placedAt(site, run.db);
  if (placed === null) {
    return null;
  }
  const { node, file } = placed;
  return {
    pack,
    fn: null,
    structure: {
      ...EMPTY,
      ...boundAt(at, building),
      identity: {
        name: label,
        nameKind: "label",
        kind: "handler",
        file: shownPath(file),
        range: { start: firstLineOf(node), end: lastLineOf(node) },
        exportName: null,
        exportPath: null,
      },
      bodyContent: "elsewhere",
    },
  };
}

/** Each link and each nested value that may serve paths suss didn't read, at the path of the router it is made on. */
function besideRoutes(
  { set }: RustRouteSet,
  { run, shownPath }: Building,
): ServedBesideEntry[] {
  const links = set.outcomes.flatMap((outcome) =>
    outcome.kind === "unread" && "link" in outcome ? [outcome.link] : [],
  );
  return set.gaps.map((gap): ServedBesideEntry => {
    // A gap has no line of its own, and the link it is about does.
    const found = links.findIndex(
      (link) =>
        shownPath(spanOfKey(link.site?.() ?? "")?.file ?? "") === gap.file &&
        (link.method() ?? link.calleeText()) === gap.name,
    );
    const [link] = found === -1 ? [] : links.splice(found, 1);
    const node = rustNodeAt(run.db, link?.site?.() ?? "");
    const at = gap.kind === "unread" ? gap.at : undefined;
    const where = {
      file: gap.file,
      line: node === null ? 1 : lastLineOf(node),
      written: gap.name,
    };
    const prefix = at === undefined ? null : at.replace(/\/+$/, "");
    return prefix === null || prefix === ""
      ? { by: "unread", ...where }
      : { by: "mount", path: `${routePathOf(prefix)}/*`, ...where };
  });
}
