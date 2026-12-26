/**
 * The Rust copy of the CLI's cross-language test of a route table whose
 * prefixes the deployment sets through the environment. Rust reads the
 * environment with `std::env::var`, and the table reads such a prefix as
 * a hole only once L10 builds the environment in.
 */

import { afterAll, describe, expect, it } from "vitest";

import { composeAppRoutes } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

import type {
  RouteOutcome,
  RouteTableDeclaration,
  ServesRole,
} from "@suss/recognize";

const lastHandler = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: [{ at: 0 }],
  handler: { value: [{ last: true }] },
});

const BASED: RouteTableDeclaration = {
  roots: { kinds: { router: 0 }, children: { in: "receiver" }, in: "file" },
  joins: "asWritten",
  loops: [],
  deploymentBase: true,
  roles: {
    group: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      wrappers: { from: 1 },
      children: { in: "receiver" },
    },
    using: {
      role: "scopes",
      wrappers: { from: 0 },
      children: { in: "receiver" },
    },
    mount: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
    get: lastHandler("GET"),
  },
};

const RUST = lines(
  "use std::env;",
  "",
  "fn main() {",
  "    let app = router();",
  '    let site = app.using(logged).group(env::var("ROOT").unwrap());',
  '    site.get("/orders", orders);',
  '    site.group("/v1").get("/items", items);',
  '    site.get("", home);',
  '    site.group(env::var("VERSION").unwrap()).get("/x", versioned);',
  "",
  "    let songs = router();",
  '    songs.get("/songs", listed);',
  '    app.mount(env::var("API_BASE").unwrap(), songs);',
  "",
  "    let plain = router();",
  '    plain.group("/fixed").group(env::var("LATE").unwrap()).get("/y", late);',
  "",
  "    let optional = router();",
  '    optional.group(env::var("OPT").unwrap_or_default()).get("/z", zed);',
  '    optional.group(env::var("SET").unwrap_or("/set".into())).get("/w", set);',
  "}",
);

/** Why the environment's prefixes do not read yet. */
const ENVIRONMENT_UNBUILT =
  "waits for L10, which builds std::env::var in as an environment read the table takes as a hole";

afterAll(removePackProjects);

/** Each outcome by its method, path and handler and the wrappers it runs under, or by its reason and handler. */
function said(outcomes: readonly RouteOutcome[]): string[] {
  return outcomes.map((outcome) => {
    if (outcome.kind !== "route") {
      return "handler" in outcome
        ? `${outcome.reason} ${outcome.handler.source?.()}`
        : outcome.reason;
    }
    const wrappers = (outcome.wrappers ?? []).map((one) => one.source?.());
    const under = wrappers.length === 0 ? "" : ` [${wrappers.join(" ")}]`;
    return `${outcome.method} ${outcome.path} ${outcome.handler.source?.()}${under}`;
  });
}

describe("a route table under a base the deployment sets, read from Rust", () => {
  it.todo(
    `puts the environment's prefix in front as a hole, and says a prefix in the middle of a path is unread (${ENVIRONMENT_UNBUILT})`,
    async () => {
      const at = await packProject({ "src/main.rs": RUST });
      const set = composeAppRoutes(BASED, [
        { module: at.module("src/main.rs"), displayPath: "main" },
      ]);

      expect(said(set.outcomes)).toEqual([
        "GET {ROOT}/orders orders [logged]",
        "GET {ROOT}/v1/items items [logged]",
        "prefixUnread home",
        "prefixUnread versioned",
        "GET {API_BASE}/songs listed",
        "prefixUnread late",
        "GET {OPT}/z zed",
        "GET /set/w set",
      ]);
    },
  );
});
