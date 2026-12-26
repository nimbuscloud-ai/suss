import { afterAll, describe, expect, it } from "vitest";

import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  typed,
} from "@suss/recognize";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { lines } from "./__fixtures__/rustProject.js";
import { bindRustProject } from "./factSource.js";
import { emitRustFacts } from "./facts/modules.js";
import {
  rustDeclaredEffectsAt,
  rustErrorReturnAt,
  rustReadSites,
  rustRequestsAt,
  rustRouteSets,
} from "./pack.js";
import { discoverRustProject } from "./project.js";

import type { RouteTableDeclaration, ServesRole } from "@suss/recognize";
import type { PackProject } from "./__fixtures__/packProject.js";
import type { RustPack } from "./pack.js";
import type { RustNode } from "./parser.js";

afterAll(removePackProjects);

const serves = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: { fixed: "scope" },
  handler: { value: [{ at: 0 }] },
});

/** axum's router: its type, its method functions, and how one router goes onto another. */
const ROUTER: RouteTableDeclaration = {
  roots: {
    kinds: { Router: 0 },
    children: { in: "chain", passes: ["layer", "with_state"] },
    in: "file",
  },
  from: ["axum", "axum::routing"],
  joins: "asWritten",
  loops: [],
  roles: {
    route: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      children: { in: "chain", at: 1, passes: ["layer"] },
    },
    get: serves("GET"),
    post: serves("POST"),
    nest: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
    merge: { role: "mount", table: [{ at: 0 }], at: [], prefix: "inFront" },
  },
};

const ROUTES: RustPack = {
  name: "routes",
  protocol: "http",
  routes: [{ table: ROUTER }],
};

const REQWEST = ["reqwest"];

const CLIENT: RustPack = {
  name: "client",
  protocol: "http",
  requestRecognizers: requestRecognizersOf([
    httpRequests({
      client: anyOf(
        imported({ from: REQWEST, named: ["*", "get"] }),
        constructedFrom({ from: REQWEST, named: ["Client"] }),
        typed({ from: REQWEST, named: ["Client"] }),
      ),
    })
      .methods({
        get: { sends: "GET", url: { at: 0 } },
        post: { sends: "POST", url: { at: 0 } },
        request: { sends: { from: { at: 0 } }, url: { at: 1 } },
      })
      .example('client.get("https://example.com/orders")'),
  ]),
};

function routesOf(at: PackProject, pack = ROUTES): string[] {
  return rustRouteSets(at.files(), [pack], at.db).flatMap(({ set }) =>
    set.outcomes.map((outcome) =>
      outcome.kind === "route"
        ? `${outcome.method} ${outcome.path} ${outcome.handler.source?.()}`
        : outcome.reason,
    ),
  );
}

/** Each request claimed at a site of the file, as its method, host and path. */
function requestsOf(at: PackProject, relative: string): string[] {
  const file = at.path(relative);
  const [parsed] = at.files().filter((one) => one.parsed.path === file);
  const functions =
    parsed?.parsed.root.descendantsOfType("function_item") ?? [];
  return functions
    .flatMap(rustReadSites)
    .flatMap((site) => rustRequestsAt(site, file, [CLIENT], at.db))
    .flatMap((read) => read.claims)
    .map(
      (claim) => `${claim.method} ${claim.host ?? "-"} ${claim.path ?? "-"}`,
    );
}

describe("a route table over Rust's own spellings", () => {
  it("reads the second project's calls when a database is bound again", async () => {
    const serving = (path: string) => ({
      "src/main.rs": lines(
        "use axum::{routing::get, Router};",
        `fn app() -> Router { Router::new().route("${path}", get(ping)) }`,
      ),
    });
    const first = await packProject(serving("/first"));
    const second = await packProject(serving("/second"));

    expect(routesOf(first)).toEqual(["GET /first ping"]);

    const facts = emitRustFacts(
      first.db,
      discoverRustProject(second.root),
      second.read,
    );
    bindRustProject(first.db, { files: second.read.files, facts });
    expect(routesOf({ ...second, db: first.db })).toEqual(["GET /second ping"]);
  });

  it("reads a router built by its type's constructor, however the type and the method functions are imported", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "mod admin;",
        "use axum::{routing::{self, get}, Router};",
        "",
        "fn app(state: AppState) -> Router {",
        "    Router::new()",
        '        .route("/ping", get(ping).post(admin::pong))',
        '        .route("/late", routing::get(late))',
        '        .nest("/admin", admin::routes())',
        "        .with_state(state)",
        "}",
      ),
      "src/admin.rs": lines(
        "use axum::Router as Routes;",
        "",
        "pub fn routes() -> Routes {",
        '    let stats = Routes::<()>::default().route("/stats", axum::routing::get(stats));',
        '    axum::Router::new().merge(stats).route("/users/{id}", axum::routing::get(show))',
        "}",
      ),
    });

    expect(routesOf(at)).toEqual([
      "GET /ping ping",
      "POST /ping admin::pong",
      "GET /late late",
      "GET /admin/stats stats",
      "GET /admin/users/{id} show",
    ]);
  });

  it("leaves out a router another crate, or the project itself, calls Router", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "use relay::Router;",
        "// The project also uses axum::routing elsewhere.",
        "mod own { pub struct Router; impl Router { pub fn new() -> Self { Router } } }",
        "",
        "fn app() {",
        '    Router::new().route("/ping", get(ping));',
        '    own::Router::new().route("/own", get(ping));',
        "}",
      ),
    });

    expect(routesOf(at)).toEqual([]);
  });

  it("puts a function's router under the path it is nested at, though the call chains onto it first", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "use axum::{routing::get, Router};",
        "fn app() -> Router {",
        "    Router::new()",
        '        .nest("/orders", orders().layer(cors))',
        '        .nest("/users", users().route("/late", get(late)).with_state(state))',
        "}",
        'fn orders() -> Router { Router::new().route("/open", get(open)) }',
        'fn users() -> Router { Router::new().route("/all", get(all)) }',
      ),
    });

    expect(routesOf(at)).toEqual([
      "GET /orders/open open",
      "GET /users/all all",
      "GET /users/late late",
    ]);
  });

  it("leaves out a router that a test module of the file builds", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "use axum::{routing::get, Router};",
        'fn app() -> Router { Router::new().route("/ping", get(ping)) }',
        "",
        "#[cfg(test)]",
        "mod tests {",
        "    use axum::{routing::get, Router};",
        '    fn stub() -> Router { Router::new().route("/stub", get(ok)) }',
        "}",
      ),
    });

    expect(routesOf(at)).toEqual(["GET /ping ping"]);
  });

  it("gives nothing for a pack with no route table", async () => {
    const at = await packProject({ "src/main.rs": "fn main() {}\n" });

    expect(routesOf(at, CLIENT)).toEqual([]);
  });
});

describe("a request declaration over Rust's own spellings", () => {
  it("reads a client built in place, kept in a name, behind an Arc, declared as a parameter or a field, and the crate's own function", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "use std::sync::Arc;",
        "use reqwest::Client;",
        "",
        "struct Gateway { http: Client, shared: Arc<reqwest::Client> }",
        "",
        "impl Gateway {",
        "    async fn own(&self) -> Result<(), Error> {",
        '        self.http.get("https://a.example.com/field").send().await?;',
        '        self.shared.post("https://a.example.com/shared").send().await?;',
        "        Ok(())",
        "    }",
        "}",
        "",
        "async fn calls(http: &Client, id: u64) -> Result<(), Error> {",
        '    reqwest::get("https://b.example.com/bare").await?;',
        '    http.get(format!("https://b.example.com/users/{id}")).send().await?;',
        '    Client::new().get("https://b.example.com/inline").send().await?;',
        "    let kept = Arc::new(Client::new());",
        '    kept.clone().get("https://b.example.com/kept").send().await?;',
        '    println!("{:?}", kept.get("https://b.example.com/macro"));',
        "    Ok(())",
        "}",
      ),
    });

    expect(requestsOf(at, "src/main.rs")).toEqual([
      "GET a.example.com /field",
      "POST a.example.com /shared",
      "GET b.example.com /bare",
      "GET b.example.com /users/{id}",
      "GET b.example.com /inline",
      "GET b.example.com /kept",
      "GET b.example.com /macro",
    ]);
  });

  it("reads a parameter by the type it states, though a caller passes a value the run can't type", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "use reqwest::Client;",
        "",
        "async fn ping(client: &Client) {",
        '    client.get("https://a.example.com/ping").send().await;',
        "}",
        "",
        "async fn starts(pool: Pool) {",
        "    ping(&pool.next()).await;",
        "    ping(&Client::new()).await;",
        "}",
      ),
    });

    expect(requestsOf(at, "src/main.rs")).toEqual(["GET a.example.com /ping"]);
  });

  it("claims nothing for the same method on a map or on another crate's client", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "use std::collections::HashMap;",
        "",
        "fn calls(seen: HashMap<String, String>, other: relay::Client) {",
        '    seen.get("https://example.com/a");',
        '    other.get("https://example.com/b");',
        "}",
      ),
    });

    expect(requestsOf(at, "src/main.rs")).toEqual([]);
  });
});

describe("the module ops the pack runner gives a pattern", () => {
  const WIRING = lines(
    "use lib::kit;",
    "",
    "static STARTED: Kit = kit::boot();",
    'const VERSION: &str = "v1";',
    "",
    "struct Options { size: u8 }",
    "",
    '#[lib::traced(level = "info")]',
    "fn build() {",
    "    kit::start(|| kit::inner());",
    "    let options = Options { size: kit::size() };",
    '    println!("{}", kit::shown());',
    "}",
  );

  it("exports the items the file declares, and not what it imports", async () => {
    const at = await packProject({ "src/main.rs": WIRING });

    expect(
      at
        .module("src/main.rs")
        .exports()
        .map((member) => member.name)
        .sort(),
    ).toEqual(["Options", "STARTED", "VERSION", "build"]);
  });

  it("lists a static's calls for the module body, and every call for the file, a macro's arguments included and a struct literal left out", async () => {
    const at = await packProject({ "src/main.rs": WIRING });
    const callees = (scope: "moduleBody" | "file") =>
      at
        .module("src/main.rs")
        .calls(scope)
        .map((call) => call.calleeText());

    expect(callees("moduleBody")).toEqual(["kit::boot"]);
    expect(callees("file")).toEqual([
      "kit::boot",
      "kit::start",
      "kit::inner",
      "kit::size",
      "println",
      "kit::shown",
    ]);
  });

  it("lists nothing for a file with no calls", async () => {
    const at = await packProject({ "src/main.rs": "struct Empty;\n" });

    expect(at.module("src/main.rs").calls("file")).toEqual([]);
  });
});

describe("the sites a pack's hooks run at", () => {
  const HANDLE = lines(
    "fn handle(items: Vec<u8>) {",
    "    take(items[0], cfg.port);",
    '    println!("{}", cfg.host);',
    "    spawn(move || later());",
    "}",
  );

  it("visits each index, field and call of a function, in a macro too, and none inside a closure", async () => {
    const at = await packProject({ "src/main.rs": HANDLE });
    const fn = at.nodeAt("src/main.rs", "fn handle", "function_item");

    expect(rustReadSites(fn).map((site) => site.text)).toEqual([
      "take(items[0], cfg.port)",
      "items[0]",
      "cfg.port",
      'println!("{}", cfg.host)',
      "cfg.host",
      "spawn(move || later())",
    ]);
  });

  it("runs an invocation hook at calls and macro calls, and an access hook at every site", async () => {
    const at = await packProject({
      "src/main.rs": 'fn handle() {\n    println!("{}", cfg.host);\n}\n',
    });
    const seen: string[] = [];
    const pack: RustPack = {
      name: "made-up",
      protocol: "in-process",
      invocationRecognizers: [
        (node) => {
          seen.push(`call ${(node as RustNode).text}`);
          return null;
        },
      ],
      accessRecognizers: [
        (node) => {
          seen.push(`read ${(node as RustNode).text}`);
          return null;
        },
      ],
    };
    const fn = at.nodeAt("src/main.rs", "fn handle", "function_item");
    for (const site of rustReadSites(fn)) {
      rustDeclaredEffectsAt(site, at.path("src/main.rs"), [pack], at.db);
    }

    expect(seen).toEqual([
      'call println!("{}", cfg.host)',
      'read println!("{}", cfg.host)',
      "read cfg.host",
    ]);
  });
});

describe("a library's macros that return an error early", () => {
  const PACK: RustPack = {
    name: "errors",
    protocol: "in-process",
    errorReturns: [
      { path: ["relay::bail"] },
      { path: ["relay::ensure"], unless: 0 },
    ],
  };
  const SOURCE = lines(
    "use relay::{bail, ensure};",
    "",
    "fn check(ok: bool) -> Result<(), Error> {",
    '    ensure!(ok, "not ok");',
    '    println!("still here");',
    '    bail!("stop");',
    '    relay::bail!("by path");',
    "}",
  );

  /** What the macro written as `text` returns early on, or null when no pack declares it. */
  const readIn = (at: PackProject, text: string, packs = [PACK]) => {
    const found = rustErrorReturnAt(
      at.nodeAt("src/main.rs", text, "macro_invocation"),
      at.path("src/main.rs"),
      packs,
      at.db,
    );
    return found?.returns === "unless"
      ? found.condition.text
      : (found?.returns ?? null);
  };

  it("says which macro returns, and the condition that keeps it from returning", async () => {
    const at = await packProject({ "src/main.rs": SOURCE });

    expect(readIn(at, "ensure!")).toBe("ok");
    expect(readIn(at, "bail!")).toBe("always");
    expect(readIn(at, "relay::bail!")).toBe("always");
    expect(readIn(at, "println!")).toBeNull();
    expect(readIn(at, "bail!", [])).toBeNull();
  });

  it("says the condition wasn't read when the macro's tokens weren't", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "use relay::ensure;",
        "fn check(ok: bool) { ensure! { ok, } }",
        "fn none() { relay::ensure!(); }",
      ),
    });

    expect(readIn(at, "ensure! {")).toBe("unreadCondition");
    expect(readIn(at, "relay::ensure!")).toBe("unreadCondition");
  });

  it.each([
    ["an alias", "use relay::bail as fail;", "fail!", "always"],
    ["an alias of the crate", "use relay as r;", "r::bail!", "always"],
    ["a glob", "use relay::*;", "bail!", "always"],
    ["a use in the function", "", "bail!", "always", "use relay::bail;"],
    ["macro_use", "#[macro_use]\nextern crate relay;", "bail!", "always"],
    [
      "a name the project re-exports",
      "mod errors { pub use relay::bail; }\nuse errors::bail;",
      "bail!",
      "always",
    ],
    ["another crate's", "use other::bail;", "bail!", null],
    ["the alias's own old name", "use relay::bail as fail;", "bail!", null],
    ["a macro nothing imports", "", "bail!", null],
    [
      "a use in another module",
      "mod errors { use relay::bail; }",
      "bail!",
      null,
    ],
    [
      "the project's own",
      "macro_rules! bail { ($e:expr) => { return Err($e) }; }",
      "bail!",
      null,
    ],
    [
      "the project's own over a glob",
      "use relay::*;\nmacro_rules! bail { ($e:expr) => { log($e) }; }",
      "bail!",
      null,
    ],
  ])(
    "reads a macro written through %s",
    async (_how, top, call, expected, inside = "") => {
      const at = await packProject({
        "src/main.rs": lines(
          "struct Error;",
          top,
          "fn check() -> Result<(), Error> {",
          `    ${inside}`,
          `    ${call}("stop");`,
          "}",
        ),
      });

      expect(readIn(at, `${call}("stop")`)).toBe(expected);
    },
  );
});
