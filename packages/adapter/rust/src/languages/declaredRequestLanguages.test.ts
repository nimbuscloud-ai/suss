/**
 * The Rust copy of the CLI's cross-language test of one HTTP client
 * library declared once with `@suss/recognize`. The declaration adds the
 * crate's path. The other languages read the requests off client units,
 * which wait for L9, so this reads the claims the pack runner makes at
 * each call.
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
import { lines } from "../__fixtures__/rustProject.js";
import { rustReadSites, rustRequestsAt } from "../pack.js";

import type { RustPack } from "../pack.js";

const RELAY = ["relayhttp", "Relayhttp", "relay"];

const REQUESTS = httpRequests({
  client: anyOf(
    imported({ from: RELAY, named: ["*"] }),
    constructedFrom({ from: RELAY, named: ["Session", "Relayhttp"] }),
  ),
})
  .methods({
    get: { sends: "GET", url: { at: 0 } },
    request: { sends: { from: { at: 0 } }, url: { at: 1 } },
  })
  .baseUrl({ at: 0, joins: "appended" })
  .example('relay::get("/orders")');

const PACK: RustPack = {
  name: "relay",
  protocol: "http",
  requestRecognizers: requestRecognizersOf([REQUESTS]),
};

const STORE = lines(
  "fn list() -> Response {",
  '    relay::get("/orders")',
  "}",
  "",
  "fn remove() -> Response {",
  '    relay::request("DELETE", "/orders/1")',
  "}",
  "",
  "fn based() -> Response {",
  '    let session = relay::Session::new("https://api.example.com/v1");',
  '    session.get("users")',
  "}",
  "",
  "fn unread(url: &str) -> Response {",
  "    relay::get(url)",
  "}",
  "",
  "struct Resource { base: String }",
  "",
  "impl Resource {",
  "    fn fetch_all(&self) -> Response {",
  '        relay::get(format!("/v2{}", self.base))',
  "    }",
  "}",
  "",
  'static USERS: Resource = Resource { base: "/users" };',
  "",
  'static ORDERS: Resource = Resource { base: "/orders" };',
);

afterAll(removePackProjects);

/** Each request the runner claims in the file, as method, path and host, sorted. */
async function requests(): Promise<string[]> {
  const at = await packProject({ "src/main.rs": STORE });
  const file = at.path("src/main.rs");
  const [parsed] = at.files().filter((one) => one.parsed.path === file);
  return (parsed?.parsed.root.descendantsOfType("function_item") ?? [])
    .flatMap(rustReadSites)
    .flatMap((call) =>
      rustRequestsAt(call, file, [PACK], at.db).flatMap((read) => read.claims),
    )
    .map((claim) => `${claim.method} ${claim.path ?? "-"} ${claim.host ?? "-"}`)
    .sort();
}

describe("a request chain declared once, read from Rust", () => {
  it("reads the requests the other languages read, and a method's request under each construction of its type", async () => {
    expect(await requests()).toEqual([
      "DELETE /orders/1 -",
      "GET - -",
      "GET /orders -",
      "GET /v1/users api.example.com",
      "GET /v2/orders -",
      "GET /v2/users -",
    ]);
  });
});
