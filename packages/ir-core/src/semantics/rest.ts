/**
 * The REST protocol as a boundary.
 *
 * A boundary here is one route, identified by an HTTP method and a
 * path. The method can be `"*"` for a handler that responds to every
 * method, or null when the source never says which method. The path is
 * null when the source never gives one. An empty string is invalid in
 * both fields, because a blank value with a special meaning is easy for
 * a reader to miss.
 *
 * `normalizePath`, `methodsAgree` and `routePathAdmits` are exported
 * because more than one checker compares paths and methods, and they
 * all have to do it the same way.
 */

import { z } from "zod";

import { patternHole, referenceFromName } from "../boundaryName.js";
import {
  hostCanBeOwn,
  isLoopbackHost,
  isServiceName,
  originHost,
  pathAfterOrigin,
} from "../urlPath.js";
import { defineBoundarySemantics } from "./definition.js";
import {
  isCatchAll,
  pathAfterBaseUrl,
  pathSpansShapes,
  pathsMeet,
  patternAdmits,
  rangedHole,
  requestRank,
} from "./pathPattern.js";

import type { Reference } from "../boundaryName.js";
import type { Deployment } from "../deployment.js";
import type { Semantics } from "./registry.js";

export const RestSemanticsSchema = z.object({
  name: z.literal("rest"),
  /**
   * Uppercase HTTP method ("GET", "POST", …), `"*"` for a handler that
   * responds to every method, or null when this source does not say
   * which method.
   */
  method: z.string().min(1).nullable(),
  /** Normalized route path ("/users/{id}"), or null when this source does not give one. */
  path: z.string().min(1).nullable(),
  /**
   * Status codes the producing source declared explicitly, such as
   * OpenAPI responses or CloudFormation MethodResponses. They are kept
   * here so the pairing layer can see them without unwrapping any
   * metadata. Absent or empty for an inferred source.
   */
  declaredResponses: z.array(z.number()).optional(),
  /**
   * The host a client wrote in an absolute URL, with its port
   * (`api.example.com:8443`). A piece suss could not read is written
   * `{name}`. Absent for a relative URL and for a route.
   */
  host: z.string().min(1).optional(),
  /**
   * True for a route the framework also serves with `.{format}` after
   * its path, the way Rails serves `/search.json` from `get "search"`.
   */
  optionalFormat: z.boolean().optional(),
});

export type RestSemantics = z.infer<typeof RestSemanticsSchema>;

/** A path that opens with a hole, and the rest of the path after it. */
const OPENING_HOLE = /^\{([^{}]+)\}(.*)$/;

/**
 * The reference for a base URL the source left open. Only a hole at the
 * front of the path is a base URL. A hole further along is a route
 * parameter: `/orders/{id}` means every id, and no variable sets it.
 */
function baseUrlReference(semantics: {
  path: string | null;
}): Reference | null {
  const label = OPENING_HOLE.exec(semantics.path ?? "")?.[1];
  return label === undefined ? null : referenceFromName(patternHole(label));
}

/**
 * Normalize a route path to a canonical form for matching.
 *
 * - Converts Express-style params (`:id`) to brace-style (`{id}`), and
 *   keeps a range modifier (`:id?`, `:rest+`, `:rest*`) inside the braces
 * - Strips trailing slashes (except bare `/`)
 * - Lowercases the static segments by default (params stay case-sensitive);
 *   pass `{ lowercase: false }` to keep static segment casing as written
 */
export function normalizePath(
  path: string,
  options?: { lowercase?: boolean },
): string {
  let normalized = withoutParameterConstraints(path).replace(
    /:([a-zA-Z_]\w*)([?+*]?)/g,
    "{$1$2}",
  );

  if (normalized.length > 1 && normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }

  if (options?.lowercase !== false) {
    normalized = normalized.replace(/\{[^}]+\}|[^{]+/g, (segment) =>
      segment.startsWith("{") ? segment : segment.toLowerCase(),
    );
  }

  return normalized;
}

/**
 * The path with the pattern Express lets a parameter carry,
 * `/:pk([0-9a-f]{8})`, left out. The pattern narrows the values the
 * parameter takes, and the parameter is still one segment. Parentheses
 * that follow anything but a parameter name are kept.
 */
function withoutParameterConstraints(path: string): string {
  if (!path.includes("(")) {
    return path;
  }
  let out = "";
  let i = 0;
  while (i < path.length) {
    const name = /^:[a-zA-Z_]\w*\(/.exec(path.slice(i));
    if (name === null) {
      out += path[i];
      i += 1;
      continue;
    }
    const open = i + name[0].length - 1;
    const close = closingParenthesis(path, open);
    if (close === -1) {
      return out + path.slice(i);
    }
    out += path.slice(i, open);
    i = close + 1;
  }
  return out;
}

/** Where the group opened at `open` closes, skipping escaped characters, or -1. */
function closingParenthesis(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const char = text[i];
    if (char === "\\") {
      i += 1;
      continue;
    }
    if (char === "(") {
      depth += 1;
    }
    if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * Whether the path opens with a hole, `{RootPath}/api/repos`. On a
 * client that hole is a base URL the code left open. On a route it is a
 * base path the deployment puts in front of everything the app serves,
 * so nothing in the code says where the route is served.
 */
export function opensWithBase(path: string): boolean {
  return OPENING_HOLE.test(path);
}

/**
 * The normalized path with a base in front of it left out, `/api/repos`
 * for `{RootPath}/api/repos`. Pairing reads that base as the origin on
 * either side, so a reader that compares a route with a path written
 * without the base, such as a spec's or a person's, compares this.
 */
export function pathAfterBase(path: string): string {
  return pathAfterBaseUrl(normalizePath(path));
}

/**
 * The route's path with its base read as any number of segments,
 * `/{base*}/api/repos` for `{RootPath}/api/repos`, which admits every
 * request some base would make the route take. A route served at the
 * base itself admits every request.
 */
function underEveryBase(path: string): string {
  const after = pathAfterBase(path);
  const below = after.startsWith("/") ? after : "";
  return `/${rangedHole("base", "any")}${below}`;
}

/**
 * A path with every parameter name removed, for comparing two paths.
 * `/users/{id}` and `/users/:userId` both become `/users/{}`, since a
 * parameter's name does not change which requests the path serves. A
 * parameter's range stays, since `{tenant?}` serves a different set of
 * requests from `{tenant}`.
 */
export function pathShape(path: string): string {
  return normalizePath(path).replace(/\{[^{}]*?([?+*]?)\}/g, "{$1}");
}

/**
 * Whether a route path has any text besides its parameters. `/` and
 * `/{id}` have none, so without its prefix such a path fits the calls of
 * every other route with as many segments.
 */
function hasFixedText(path: string): boolean {
  return /[\p{L}\p{N}]/u.test(pathShape(path));
}

/**
 * A route as a person writes it out: one word for the method, then an
 * absolute path, `POST /orders/{id}`, or a path below a base, as a
 * report labels a route the deployment serves under one,
 * `GET {RootPath}/api/repos`. Null for any other text.
 */
function routeSpelling(raw: string): { method: string; path: string } | null {
  const found = /^(\S+) +((?:\{[^{}\s]+\})?\/.*)$/.exec(raw.trim());
  if (found === null) {
    return null;
  }
  return {
    method: (found[1] as string).toUpperCase(),
    path: found[2] as string,
  };
}

/** What a label prints in place of a method suss couldn't read. */
export const UNREAD_METHOD_LABEL = "(method unread)";

function methodLabel(semantics: RestSemantics): string {
  return semantics.method === null
    ? UNREAD_METHOD_LABEL
    : semantics.method.toUpperCase();
}

/**
 * Whether two REST methods mean the same thing. Equal methods agree,
 * and `"*"` agrees with any given method, because a handler that
 * responds to every method responds to this one. A null method means
 * the source never gave one, so it agrees with nothing.
 *
 * This is the REST counterpart of `busesAgree`. There is no list of
 * known methods, so a wildcard pairs with whatever methods consumers
 * write.
 */
export function methodsAgree(a: string | null, b: string | null): boolean {
  if (a === null || b === null) {
    return false;
  }
  return a === b || a === "*" || b === "*";
}

/**
 * Whether a declared route path admits a concrete request path. Both
 * are normalized first. A hole in the request path is compared as plain
 * text, so a mount pattern admits a route inside it and rejects a wider
 * route.
 */
export function routePathAdmits(
  declaredPath: string,
  requestPath: string,
): boolean {
  return patternAdmits(normalizePath(declaredPath), normalizePath(requestPath));
}

/** Whether two declared route paths serve at least one request in common. */
export function routePathsMeet(a: string, b: string): boolean {
  return pathsMeet(normalizePath(a), normalizePath(b));
}

/** The route path that fits every path under a prefix, `/admin/{path*}` for `/admin`. */
export function pathsUnder(prefix: string): string {
  const trimmed = prefix.replace(/\/+$/, "");
  const rooted =
    trimmed === "" || trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${rooted}/{path*}`;
}

/** The route path that fits every path with this end, `/{path*}/orders` for `/orders`. */
export function pathsEndingIn(end: string): string {
  return `/{path*}/${end.replace(/^\/+/, "")}`;
}

/**
 * The one method and path of a REST boundary, each null when suss
 * couldn't read it. The method is also null for a handler that serves
 * every one. Null for a boundary of another protocol.
 */
export function routeOf(
  semantics: Semantics | undefined,
): { method: string | null; path: string | null } | null {
  if (semantics?.name !== "rest") {
    return null;
  }
  const { method, path } = semantics;
  return {
    method: method === null || method === "*" ? null : method.toUpperCase(),
    path,
  };
}

/** The host when suss read all of it, and undefined otherwise. */
function readHost(semantics: RestSemantics): string | undefined {
  const host = semantics.host;
  return host === undefined || /[{(]/.test(host) ? undefined : host;
}

/**
 * Whether the sides name one host. A side with no host, or with one suss
 * could not read, can be anywhere, so two such sides agree.
 */
function hostsAgree(a: RestSemantics, b: RestSemantics): boolean {
  return readHost(a) === readHost(b);
}

/** Whether the client left open where the call goes: in its host, or in a base URL. */
function hostUnread(semantics: RestSemantics): boolean {
  if (semantics.host !== undefined) {
    return readHost(semantics) === undefined;
  }
  return baseUrlReference(semantics) !== null;
}

/** The paths a route serves, with the `.{format}` a framework adds. */
function servedPath(semantics: RestSemantics, path: string): string {
  const normalized = normalizePath(path);
  return semantics.optionalFormat === true
    ? withOptionalFormat(normalized)
    : normalized;
}

/** A route path with the `.{format}` a framework may add after it, the way pairing reads `optionalFormat`. */
export function withOptionalFormat(path: string): string {
  return `${path}(|.{format})`;
}

function withoutHost(semantics: RestSemantics): RestSemantics {
  const { host: _host, ...rest } = semantics;
  return rest;
}

const EMPTY_OWN_HOSTS: ReadonlySet<string> = new Set();

function hasOwnHost(ownHosts: ReadonlySet<string>, host: string): boolean {
  const lower = host.toLowerCase();
  return ownHosts.has(lower) || ownHosts.has(lower.replace(/:\d+$/, ""));
}

const isLocalHost = (host: string): boolean =>
  isLoopbackHost(host) || isServiceName(host);

function restUnsettledHostReason(
  written: RestSemantics,
  grounded: RestSemantics,
  deployment: Deployment,
  {
    allowLocal = false,
    ownHosts = EMPTY_OWN_HOSTS,
  }: {
    readonly allowLocal?: boolean;
    readonly ownHosts?: ReadonlySet<string>;
  } = {},
): string | null {
  if (grounded.host !== undefined) {
    return null;
  }
  if (written.host !== undefined) {
    if (allowLocal && isLocalHost(written.host)) {
      return null;
    }
    return `the call names the host ${written.host}, which may be a service in this run, and it isn't known which one`;
  }
  if (!OPENING_HOLE.test(written.path ?? "")) {
    return null;
  }
  const reference = baseUrlReference(written);
  const base = reference === null ? null : deployment.setTo(reference);
  const host = base === null ? undefined : originHost(base);
  if (host === undefined || hostCanBeOwn(host) || hasOwnHost(ownHosts, host)) {
    return null;
  }
  return `the deployment sets the base URL to the public host ${host}, which may be another company's API, and there is no sign that a service in this run serves it`;
}

/** The semantics with a base URL the deployment sets filled in, or null. */
function groundedBaseUrl(
  semantics: RestSemantics,
  deployment: Deployment,
): RestSemantics | null {
  const reference = baseUrlReference(semantics);
  if (reference === null) {
    return null;
  }
  const base = deployment.setTo(reference);
  if (base === null) {
    return null;
  }
  const rest = OPENING_HOLE.exec(semantics.path ?? "")?.[2] ?? "";
  const grounded = pathAfterOrigin(`${base}${rest}`);
  return { ...semantics, path: grounded === "" ? "/" : grounded };
}

export const restSemantics = defineBoundarySemantics({
  name: "rest",
  schema: RestSemanticsSchema,
  semconv: {
    // A span states the one method a request used, so a route that
    // responds to every method has nothing to compare.
    method: { name: "http.request.method", placeholderValues: ["*"] },
    path: { name: "http.route" },
    // declaredResponses is a list, and http.response.status_code is
    // the one status a request got back.
  },
  behavior: {
    /** A request goes out, a status and a body come back. */
    exchangesHttpResponses: true,
    leavesTheProcess: true,
    reportsUnpairedItself: false,
    /** `"METHOD /normalized/path"`, or null when either half is missing. */
    identityKey(semantics) {
      if (semantics.method === null || semantics.path === null) {
        return null;
      }
      return `${semantics.method.toUpperCase()} ${normalizePath(semantics.path)}`;
    },
    /**
     * The bucket has only the path, so a `"*"` route lands with the
     * consumers that each give a method, and `methodsAgree` compares the
     * methods inside the bucket. The identity key is still what a reader
     * sees and what a suppression targets ("GET /users", "* /users").
     *
     * Parameter names are dropped too. A hand-written spec writes
     * `{userId}` where the Express route that serves it writes `:id`,
     * and both match the same requests. Pairing on the name would leave
     * two boundaries that never meet.
     */
    pairingKey(semantics) {
      if (semantics.method === null || semantics.path === null) {
        return null;
      }
      const shape = pathShape(pathAfterBase(semantics.path));
      const host = readHost(semantics);
      return host === undefined ? `rest ${shape}` : `rest //${host}${shape}`;
    },
    /**
     * A spec writes `/teams/{team_id}` where the route that serves it
     * writes `/teams/:id`. The method stays in, so a `"*"` handler is
     * never compared with the document for one method. A spec puts its
     * own base path in front of each path, so a route below a base the
     * deployment sets meets it on the path after the base.
     */
    operationKey(semantics) {
      if (semantics.method === null || semantics.path === null) {
        return null;
      }
      return `${semantics.method.toUpperCase()} ${pathShape(pathAfterBase(semantics.path))}`;
    },
    sidesAgree(a, b) {
      return methodsAgree(a.method, b.method) && hostsAgree(a, b);
    },
    /** A call with a path and a method suss couldn't read is a call with the method `"*"`. */
    unreadAgreement(semantics) {
      return semantics.method === null && semantics.path !== null
        ? { ...semantics, method: "*" }
        : null;
    },
    agreementLabel(semantics) {
      return semantics.method?.toUpperCase() ?? null;
    },
    withoutOpenName(semantics) {
      const { path } = semantics;
      return path === null || hasFixedText(path)
        ? null
        : { rest: path, semantics: { ...semantics, path: null } };
    },
    spansBuckets(semantics) {
      return (
        semantics.path !== null &&
        (semantics.optionalFormat === true ||
          pathSpansShapes(pathAfterBase(semantics.path)))
      );
    },
    isCatchAll(semantics) {
      return (
        semantics.path !== null &&
        isCatchAll(normalizePath(pathAfterBase(semantics.path)))
      );
    },
    bucketsMeet(a, b, options) {
      if (a.path === null || b.path === null || !hostsAgree(a, b)) {
        return false;
      }
      if (
        options?.literalMeetsParameter === false &&
        isCatchAll(normalizePath(pathAfterBase(a.path)))
      ) {
        return false;
      }
      return pathsMeet(servedPath(a, a.path), servedPath(b, b.path), options);
    },
    /**
     * A catch-all or parameter-only route never takes a call whose host
     * suss could not read, since nothing else ties that call to this app.
     */
    pairRank(provider, consumer) {
      if (provider.path === null || consumer.path === null) {
        return [];
      }
      const route = normalizePath(provider.path);
      if (
        hostUnread(consumer) &&
        (isCatchAll(route) || (route !== "/" && !hasFixedText(route)))
      ) {
        return null;
      }
      return requestRank(
        servedPath(provider, provider.path),
        normalizePath(consumer.path),
      );
    },
    /**
     * The identity key, with a missing half still readable: `(method
     * unread)` when suss couldn't read the method, and `?` when it
     * couldn't read the path. Null when both are missing, since then
     * there is nothing to show.
     */
    displayLabel(semantics) {
      if (semantics.method === null && semantics.path === null) {
        return null;
      }
      const path =
        semantics.path === null ? "?" : normalizePath(semantics.path);
      return `${methodLabel(semantics)} ${path}`;
    },
    /**
     * With both halves present, the method goes through `methodsAgree`
     * (so a `"*"` route matches every method) and the path through
     * `routePathAdmits`. A route missing either half might still handle
     * the request, and this declaration cannot settle that, so the
     * result is `"unknown"`. So is a request some value of a route's
     * base would make the route take, and `"nomatch"` when none would.
     */
    servesRequest(semantics, method, path) {
      if (semantics.method === null || semantics.path === null) {
        return "unknown";
      }

      if (!methodsAgree(semantics.method, method.toUpperCase())) {
        return "nomatch";
      }

      if (opensWithBase(semantics.path)) {
        return routePathAdmits(underEveryBase(semantics.path), path)
          ? "unknown"
          : "nomatch";
      }

      return routePathAdmits(semantics.path, path) ? "match" : "nomatch";
    },
    /**
     * A route the registration pattern admits is inside it. A route
     * without a path counts as outside, because nothing shows that the
     * pattern covers it.
     */
    withinScope(semantics, scope) {
      return semantics.path !== null && routePathAdmits(scope, semantics.path);
    },
    /**
     * A call whose base URL the deployment fills in, resolved to the
     * path it reaches, and a call to a host that can be the project's
     * own, with the host left out so it meets the route.
     *
     * The source cannot settle a base URL on its own, so the adapter
     * leaves the hole in. `API_BASE` could be `http://backend.internal`,
     * and then the path is `/orders`. It could equally be `/api/v2`, and
     * then the path is `/api/v2/orders`. Filling in the deployed value
     * and reading the path back out gets the right one either way, and
     * a base the deployment sets counts as the app's own.
     */
    /** A listed host matches with or without the port the call gives. */
    withoutOwnHost(semantics, ownHosts) {
      return semantics.host !== undefined &&
        hasOwnHost(ownHosts, semantics.host)
        ? withoutHost(semantics)
        : null;
    },
    unsettledHostReason: restUnsettledHostReason,
    hostAllowsLiteralToMeetParameter(
      written,
      grounded,
      deployment,
      ownHosts = EMPTY_OWN_HOSTS,
    ) {
      if (
        restUnsettledHostReason(written, grounded, deployment, {
          allowLocal: true,
          ownHosts,
        }) !== null
      ) {
        return false;
      }
      return written.host === undefined || isLocalHost(written.host);
    },
    statedHost(semantics, deployment) {
      const direct = readHost(semantics);
      if (direct !== undefined) {
        return direct.toLowerCase();
      }
      if (!OPENING_HOLE.test(semantics.path ?? "")) {
        return null;
      }
      const reference = baseUrlReference(semantics);
      const base = reference === null ? null : deployment.setTo(reference);
      const host = base === null ? undefined : originHost(base);
      return host === undefined || /[{(]/.test(host) ? null : host;
    },
    groundName(semantics, deployment) {
      const based = groundedBaseUrl(semantics, deployment);
      const grounded = based ?? semantics;
      const host = readHost(grounded);
      return host !== undefined && hostCanBeOwn(host)
        ? withoutHost(grounded)
        : based;
    },
    nameReference: baseUrlReference,
    ruleBoundary: {
      claims(raw) {
        return routeSpelling(raw) !== null;
      },
      normalize(raw) {
        const route = routeSpelling(raw);
        return route === null
          ? raw.trim()
          : `${route.method} ${normalizePath(route.path)}`;
      },
    },
    /**
     * A route written out picks out the routes with its method and its
     * path, whatever each one calls its parameters, the same way pairing
     * puts `{id}` and `:orderId` in one bucket. `POST /orders` leaves out
     * `POST /orders/{id}/cancel`, which only shares its words. Pairing
     * reads a base as the origin, so `GET /api/repos` and
     * `GET {RootPath}/api/repos` each pick out both routes.
     */
    spelledInFull: {
      claims(raw) {
        return routeSpelling(raw) !== null;
      },
      picksOut(raw, semantics) {
        const route = routeSpelling(raw);
        return (
          route !== null &&
          semantics.path !== null &&
          route.method === methodLabel(semantics) &&
          pathShape(pathAfterBase(route.path)) ===
            pathShape(pathAfterBase(semantics.path))
        );
      },
    },
  },
});
