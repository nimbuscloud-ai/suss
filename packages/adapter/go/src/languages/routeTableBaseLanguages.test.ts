/**
 * The Go copy of the CLI's cross-language test of a route table whose
 * prefixes the deployment sets through the environment, in the gin and
 * chi forms. Go reads the environment with `os.Getenv`, and the table
 * reads such a prefix as a hole only once L10 builds the environment in.
 * Go has no `??`, so the two fallbacks are written as a helper that
 * returns the default when the variable is empty.
 */

import { afterAll, describe, expect, it } from "vitest";

import { composeAppRoutes } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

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
    use: {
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

const GO = `package main

import "os"

func getenvOr(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func main() {
	app := router()
	site := app.use(logged).group(os.Getenv("ROOT"))
	site.get("/orders", orders)
	site.group("/v1").get("/items", items)
	site.get("", home)
	site.group(os.Getenv("VERSION")).get("/x", versioned)

	songs := router()
	songs.get("/songs", listed)
	app.mount(os.Getenv("API_BASE"), songs)

	plain := router()
	plain.group("/fixed").group(os.Getenv("LATE")).get("/y", late)

	optional := router()
	optional.group(getenvOr("OPT", "")).get("/z", zed)
	optional.group(getenvOr("SET", "/set")).get("/w", set)
}
`;

/** Why the environment's prefixes do not read yet. */
const ENVIRONMENT_UNBUILT =
  "waits for L10, which builds os.Getenv in as an environment read the table takes as a hole";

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

describe("a route table under a base the deployment sets, read from Go", () => {
  it.todo(
    `puts the environment's prefix in front as a hole, and says a prefix in the middle of a path is unread (${ENVIRONMENT_UNBUILT})`,
    async () => {
      const at = await packProject({ "main.go": GO });
      const set = composeAppRoutes(BASED, [
        { module: at.module("main.go"), displayPath: "main" },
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
