/**
 * The Go copy of the CLI's cross-language test of one HTTP client library
 * declared once with `@suss/recognize`. The declaration adds Go's own
 * spellings: the library's import path, its exported `Get` and `Request`,
 * and `NewSession`, the function Go builds a client with. The other
 * languages read the requests off client units, which wait for L9, so
 * this reads the claims the pack runner makes at each call.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
} from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { goRequestsAt } from "../pack.js";

import type { GoPack } from "../pack.js";
import type { GoNode } from "../parser.js";

const RELAY = ["relayhttp", "Relayhttp", "example.com/relayhttp"];

const REQUESTS = httpRequests({
  client: anyOf(
    imported({ from: RELAY, named: ["*"] }),
    constructedFrom({
      from: RELAY,
      named: ["Session", "Relayhttp", "NewSession"],
    }),
  ),
})
  .methods({
    get: { sends: "GET", url: { at: 0 } },
    Get: { sends: "GET", url: { at: 0 } },
    request: { sends: { from: { at: 0 } }, url: { at: 1 } },
    Request: { sends: { from: { at: 0 } }, url: { at: 1 } },
  })
  .baseUrl({ at: 0, joins: "appended" })
  .example('relayhttp.Get("/orders")');

const PACK: GoPack = {
  name: "relay",
  protocol: "http",
  requestRecognizers: requestRecognizersOf([REQUESTS]),
};

const STORE = `package store

import "example.com/relayhttp"

func List() any {
	return relayhttp.Get("/orders")
}

func Remove() any {
	return relayhttp.Request("DELETE", "/orders/1")
}

func Based() any {
	session := relayhttp.NewSession("https://api.example.com/v1")
	return session.Get("users")
}

func Unread(url string) any {
	return relayhttp.Get(url)
}

type Resource struct{ base string }

func (r *Resource) FetchAll() any {
	return relayhttp.Get("/v2" + r.base)
}

var Users = &Resource{base: "/users"}

var Orders = &Resource{base: "/orders"}
`;

/** Why a field a method reads does not read under each construction yet. */
const RECEIVER_TYPE_UNMATCHED =
  "waits for src/facts to state a receiver's instanceOf as the type spec its name binds, which allocates names, so a field reads under each construction";

afterAll(removePackProjects);

function callsIn(node: GoNode): GoNode[] {
  const own = node.type === "call_expression" ? [node] : [];
  return [...own, ...node.namedChildren.flatMap(callsIn)];
}

/** Each request the runner claims in the file, as method, path and host, sorted. */
async function requests(): Promise<string[]> {
  const at = await packProject({ "store/store.go": STORE });
  const file = at.path("store/store.go");
  const [parsed] = at.files().filter((one) => one.parsed.path === file);
  return callsIn(parsed?.parsed.root as GoNode)
    .flatMap((call) =>
      goRequestsAt(call, file, [PACK], at.db).flatMap((read) => read.claims),
    )
    .map((claim) => `${claim.method} ${claim.path ?? "-"} ${claim.host ?? "-"}`)
    .sort();
}

describe("a request chain declared once, read from Go", () => {
  it("reads the requests the other languages read, through a package and a client built on a base", async () => {
    expect(await requests()).toEqual(
      expect.arrayContaining([
        "DELETE /orders/1 -",
        "GET - -",
        "GET /orders -",
        "GET /v1/users api.example.com",
      ]),
    );
  });

  it.todo(
    `reads a method's request under each construction of its type (${RECEIVER_TYPE_UNMATCHED})`,
    async () => {
      expect(await requests()).toEqual([
        "DELETE /orders/1 -",
        "GET - -",
        "GET /orders -",
        "GET /v1/users api.example.com",
        "GET /v2/orders -",
        "GET /v2/users -",
      ]);
    },
  );
});
