/**
 * Compares what goRouteUnits says about a program with what the
 * interpreter finds the app serves.
 *
 * Each route the app serves is one of:
 *   right      suss gives its path, method, handler and middleware, and says which may not run
 *   branch     the same, but a branch may give it other middleware, and suss doesn't say that
 *   unread     suss says it couldn't read some part of it
 *   wrong      suss gives a certain handler or middleware the app wouldn't have
 *   missing    suss says nothing
 * Each route suss is certain of that no app would serve is `wrong` too.
 */

import { goRouteUnits } from "../../discovery.js";
import { parseGoSync } from "../../parser.js";
import { packProject } from "../packProject.js";
import { ROUTE_PACKS } from "../routePacks.js";
import { BASE_PATH, holeFill, parseProgram, worldsOf } from "./interpreter.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { GoRouteUnit } from "../../discovery.js";
import type { RouteLibrary } from "../routePacks.js";
import type { Program, Router, Step } from "./interpreter.js";

type Files = Record<string, string>;

interface Around {
  readonly id: string;
  readonly name: string;
  /** False for one suss lists by what the source writes, with no function behind it. */
  readonly read: boolean;
  /** Whether suss says that a condition can leave it out. */
  readonly mayNotRun: boolean;
}

/** One route suss lists. */
interface Claim {
  readonly method: string;
  readonly path: string | null;
  readonly why: string;
  readonly handler: Around;
  readonly around: readonly Around[];
  readonly at: string;
  readonly inTests: boolean;
}

interface Said {
  readonly claims: readonly Claim[];
  readonly beside: readonly ServedBesideEntry[];
}

export interface Finding {
  readonly kind: string;
  readonly said: string;
  readonly served: string;
}

export interface Verdict {
  readonly counts: Readonly<Record<string, number>>;
  readonly findings: readonly Finding[];
}

/** One path and handler the app serves, with each chain of middleware some branch gives it. */
interface ServedRoute {
  readonly path: string;
  readonly methods: Set<string>;
  readonly handler: Step;
  readonly chains: Map<string, readonly Step[]>;
}

export async function compare(
  files: Files,
  library: RouteLibrary,
): Promise<Verdict> {
  const programs = worldsOf(() => parseProgram(files, parseGoSync));
  return verdictOf(programs, await saidOf(files, library), files);
}

/** What suss makes of the program. */
async function saidOf(files: Files, library: RouteLibrary): Promise<Said> {
  const project = await packProject(files);
  const { routes, wrappers, servedBeside } = goRouteUnits(
    project.files(),
    ROUTE_PACKS[library],
    project.db,
  );
  const known = new Set(
    wrappers.map(
      ({ structure: { identity } }) =>
        `${identity.file}:${identity.range.start}:${identity.name}`,
    ),
  );
  return {
    claims: routes.map((route) => claimOf(route, known)),
    beside: [...servedBeside.values()].flat(),
  };
}

function claimOf(
  { structure, inTests, registered }: GoRouteUnit,
  known: ReadonlySet<string>,
): Claim {
  const { identity, boundaryBinding, unreadBinding } = structure;
  const semantics = boundaryBinding?.semantics;
  const served =
    semantics?.name === "rest" ? semantics : { method: undefined, path: null };
  return {
    method: served.method ?? "?",
    // A path that starts with a hole is under the base the deployment sets.
    path: served.path?.replace(/^\{[^{}]+\}/, BASE_PATH) ?? null,
    why: unreadBinding ?? "",
    handler: {
      id: `${identity.file}:${identity.range.start}`,
      name: identity.name,
      read: structure.bodyContent !== "elsewhere",
      mayNotRun: false,
    },
    around: (structure.wrappers ?? []).map(
      ({ file, line, name, mayNotRun }) => ({
        id: `${file}:${line}`,
        name,
        read: known.has(`${file}:${line}:${name}`),
        mayNotRun: mayNotRun !== undefined,
      }),
    ),
    at: `${registered.file}:${registered.line}`,
    inTests,
  };
}

/** Whether what suss lists for one step is that step. A library's own function is listed by what the source writes. */
function isStep(one: Around, step: Step | undefined): boolean {
  if (step === undefined) {
    return false;
  }
  if (one.read) {
    return one.id === step.id;
  }
  const written = one.name.replace(/\(.*$/s, "");
  return (
    step.id === `lib:${written}` ||
    step.name === `${written}.ServeHTTP` ||
    step.name === `${written.split(".").pop()}.ServeHTTP`
  );
}

type Match = "same" | "unread" | "missing" | "extra" | "order" | "other";

/** Whether these steps are what suss lists, apart from some of the ones it says may not run. */
function isWhatRan(said: readonly Around[], steps: readonly Step[]): boolean {
  const [one, ...others] = said;
  if (one === undefined) {
    return steps.length === 0;
  }
  return (
    (isStep(one, steps[0]) && isWhatRan(others, steps.slice(1))) ||
    (one.mayNotRun && isWhatRan(others, steps))
  );
}

/** How the middleware suss gives compares with what ran. */
function aroundMatch(all: readonly Around[], steps: readonly Step[]): Match {
  if (isWhatRan(all, steps)) {
    return "same";
  }
  const said = all.filter(
    (one) =>
      !(one.mayNotRun && one.read) || steps.some((step) => isStep(one, step)),
  );
  const sure = said.filter(
    (one) => one.read || steps.some((step) => isStep(one, step)),
  );
  if (areInOrder(sure, steps)) {
    return sure.length < said.length ? "unread" : "missing";
  }
  const left = [...steps];
  const extra = sure.filter((one) => {
    const i = left.findIndex((step) => isStep(one, step));
    if (i >= 0) {
      left.splice(i, 1);
    }
    return i < 0;
  });
  if (extra.length === 0) {
    return left.length === 0 ? "order" : "other";
  }
  return left.length === 0 ? "extra" : "other";
}

function areInOrder(sure: readonly Around[], steps: readonly Step[]): boolean {
  let at = 0;
  for (const step of steps) {
    const next = sure[at];
    if (next !== undefined && isStep(next, step)) {
      at += 1;
    }
  }
  return at === sure.length;
}

/** Whether the step before the handler is a project type's `ServeHTTP`, which suss lists as the handler. */
function isAdapter(handler: Around, steps: readonly Step[]): boolean {
  const before = steps.at(-2);
  return (
    before?.name.endsWith(".ServeHTTP") === true && isStep(handler, before)
  );
}

/** How one route suss lists compares with one chain that ran, or null when suss lists another handler. */
function chainMatch(claim: Claim, steps: readonly Step[]): Match | null {
  if (isStep(claim.handler, steps.at(-1))) {
    return aroundMatch(claim.around, steps.slice(0, -1));
  }
  if (isAdapter(claim.handler, steps)) {
    return aroundMatch(claim.around, steps.slice(0, -2));
  }
  return claim.handler.read ? null : "unread";
}

function pathTakes(template: string, path: string): boolean {
  const source = template
    .split(/(\{[^{}]+\}|\*$)/)
    .map(segmentSource)
    .join("");
  return new RegExp(`^${source}$`).test(path);
}

function segmentSource(part: string): string {
  if (part === "*" || /^\{.*\*\}$/.test(part)) {
    return ".*";
  }
  return /^\{.*\}$/.test(part)
    ? "[^/]+"
    : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function trimmed(path: string): string {
  return path.length > 1 ? path.replace(/\/$/, "") : path;
}

function showSteps(steps: readonly Step[]): string {
  const around = steps.slice(0, -1).map(({ name, id }) => `${name}@${id}`);
  const handler = steps.at(-1);
  return `${handler?.name}@${handler?.id} [${around.join(", ")}]`;
}

function showClaim({ method, path, why, handler, around }: Claim): string {
  return `${method} ${path ?? `(${why})`} ${handler.name}@${handler.id} [${around.map(showAround).join(", ")}]`;
}

function showAround({ name, id, read, mayNotRun }: Around): string {
  const shown = read ? `${name}@${id}` : `${name}?`;
  return mayNotRun ? `maybe ${shown}` : shown;
}

const MATCH_KIND: Readonly<Record<Match, string>> = {
  same: "right",
  unread: "unread",
  missing: "wrong:middleware missing",
  extra: "wrong:middleware extra",
  order: "wrong:middleware order",
  other: "wrong:middleware other",
};
/** Best first, so a route two servers serve is judged by the one suss describes. */
const RANK = [...Object.values(MATCH_KIND), "wrong:handler"];

const NOTHING_SERVES = "nothing serves it";

interface Judged {
  readonly kind: string;
  readonly served: string;
}

/** The chain that comes closest to what suss says, or null when nothing ran. */
function closestChain(
  claim: Claim,
  ran: readonly (readonly Step[])[],
): Judged | null {
  const [best] = ran
    .map((steps) => {
      const match = chainMatch(claim, steps);
      return {
        kind: match === null ? "wrong:handler" : MATCH_KIND[match],
        served: showSteps(steps),
      };
    })
    .sort((a, b) => RANK.indexOf(a.kind) - RANK.indexOf(b.kind));
  return best ?? null;
}

/** What the app does with a request for a route suss is certain of the path of. */
function judge(
  claim: Claim,
  claimed: string,
  programs: readonly Program[],
): Judged {
  const path = holeFill(claimed.replace(/\{[^{}]+\*\}/g, "zz9"));
  const paths = [path, trimmed(path), `${trimmed(path)}/`];
  const ask = (
    routersOf: (program: Program) => readonly Router[],
    method: string,
  ): Step[][] =>
    programs.flatMap((program) =>
      routersOf(program).flatMap((router) => {
        const ran = paths
          .map((one) => program.request(router, method, one))
          .find((steps) => steps !== null);
        return ran === undefined || ran === null ? [] : [ran];
      }),
    );
  const method = claim.method === "*" ? "PATCH" : claim.method;
  const served = closestChain(
    claim,
    ask((program) => program.servers, method),
  );
  if (served !== null) {
    return served;
  }
  const apart = closestChain(
    claim,
    ask(
      ({ built, reached }) => built.filter((router) => !reached.has(router)),
      method,
    ),
  );
  if (apart !== null) {
    return { kind: "unserved router", served: NOTHING_SERVES };
  }
  // A mounted router with no routes is listed with a handler suss can't read.
  if (!claim.handler.read && claimed.endsWith("*")) {
    return { kind: "empty mount", served: NOTHING_SERVES };
  }
  const others = ["GET", "POST", "PATCH"].flatMap((other) =>
    ask((program) => program.servers, other),
  );
  return {
    kind: others.length > 0 ? "wrong:method" : "wrong:path",
    served: NOTHING_SERVES,
  };
}

function servedRoutes(programs: readonly Program[]): ServedRoute[] {
  const routes = new Map<string, ServedRoute>();
  for (const { method, path, steps } of programs.flatMap((p) => p.served())) {
    const handler = steps.at(-1);
    if (handler === undefined) {
      continue;
    }
    const key = `${path} ${handler.id}`;
    const one = routes.get(key) ?? {
      path,
      methods: new Set<string>(),
      handler,
      chains: new Map(),
    };
    one.methods.add(method);
    one.chains.set(steps.map(({ id }) => id).join(" "), steps);
    routes.set(key, one);
  }
  return [...routes.values()];
}

/** What suss says about one chain, the best of the routes it lists there. */
function saidOfChain(
  on: readonly Claim[],
  steps: readonly Step[],
): "right" | "unread" | "wrong" | "none" {
  const matches = on.map((claim) => chainMatch(claim, steps));
  if (matches.includes("same")) {
    return "right";
  }
  if (matches.includes("unread")) {
    return "unread";
  }
  return matches.some((match) => match !== null) ? "wrong" : "none";
}

/** What suss says about one route the app serves. */
function routeKind(
  { path, handler, chains }: ServedRoute,
  on: readonly Claim[],
  { claims, beside }: Said,
): string {
  const kinds = new Set(
    [...chains.values()].map((steps) => saidOfChain(on, steps)),
  );
  if (on.length > 0) {
    const [only] = kinds;
    if (kinds.size === 1 && only !== undefined && only !== "none") {
      return only;
    }
    return kinds.has("wrong") || !kinds.has("unread") ? "branch" : "unread";
  }
  const isUnread =
    claims.some(
      (claim) =>
        claim.path === null &&
        // suss is certain of this one, so it says nothing about a route the app does serve.
        !claim.why.startsWith("Nothing serves this route") &&
        (!claim.handler.read || isStep(claim.handler, handler)),
    ) ||
    beside.some(
      (entry) =>
        (entry.by === "unread" || entry.by === "mount") &&
        (entry.path === undefined || pathTakes(entry.path, path)),
    );
  return isUnread ? "unread" : "missing";
}

function isServedAt(claim: Claim, { path, methods }: ServedRoute): boolean {
  return (
    claim.path !== null &&
    (pathTakes(claim.path, path) ||
      pathTakes(trimmed(claim.path), trimmed(path))) &&
    (claim.method === "*" || methods.has(claim.method))
  );
}

/**
 * Whether a route is one a function registered for a whole subtree takes
 * and hands to a router of its own. suss lists the function there, and
 * the routes under it separately.
 */
function isPassedOn(claim: Claim, route: ServedRoute): boolean {
  return (
    claim.path?.endsWith("/*") === true &&
    isServedAt(claim, route) &&
    [...route.chains.values()].every((steps) =>
      steps.slice(0, -1).some((step) => isStep(claim.handler, step)),
    )
  );
}

/** Each line that starts a server, as `file:line`. */
function serversWritten(files: Files): string[] {
  return Object.entries(files).flatMap(([path, text]) =>
    text
      .split("\n")
      .flatMap((line, at) =>
        /\.(ListenAndServe|Run)\(/.test(line) ? [`${path}:${at + 1}`] : [],
      ),
  );
}

function verdictOf(
  programs: readonly Program[],
  said: Said,
  files: Files,
): Verdict {
  const counts: Record<string, number> = {};
  const findings: Finding[] = [];
  const add = (kind: string, finding: Omit<Finding, "kind"> | null): void => {
    counts[kind] = (counts[kind] ?? 0) + 1;
    if (finding !== null) {
      findings.push({ kind, ...finding });
    }
  };
  const claims = said.claims.filter(({ inTests }) => !inTests);

  const served = servedRoutes(programs);
  const isForwarder = ({ path, handler }: Claim): boolean =>
    path?.endsWith("/*") === true &&
    programs.some(({ forwarded }) => forwarded.has(handler.id));
  const passing = new Set(
    claims.filter(
      (claim) =>
        isForwarder(claim) || served.some((route) => isPassedOn(claim, route)),
    ),
  );
  for (const route of served) {
    const on = claims.filter(
      (claim) => isServedAt(claim, route) && !passing.has(claim),
    );
    const kind = routeKind(route, on, { ...said, claims });
    const isFine = kind === "right" || kind === "unread";
    add(
      kind,
      isFine
        ? null
        : {
            said: on.map(showClaim).join("; ") || "nothing",
            served: `${[...route.methods].join("|")} ${route.path} ${[...route.chains.values()].map(showSteps).join(" or ")}`,
          },
    );
  }

  const isEveryServerRun = serversWritten(files).every((at) =>
    programs.some(({ ran }) => ran.has(at)),
  );
  for (const claim of claims) {
    // A route in a function nothing calls is listed as though something did.
    const isRun = programs.some(({ ran }) => ran.has(claim.at));
    if (claim.path === null || !isRun || passing.has(claim)) {
      continue;
    }
    const judged = judge(claim, claim.path, programs);
    // The path may come from a server in a function nothing calls, which is read as though something did.
    if (judged.served === NOTHING_SERVES && !isEveryServerRun) {
      continue;
    }
    if (judged.kind.startsWith("wrong") || judged.kind === "unserved router") {
      add(judged.kind, { said: showClaim(claim), served: judged.served });
    }
  }
  return { counts, findings };
}
