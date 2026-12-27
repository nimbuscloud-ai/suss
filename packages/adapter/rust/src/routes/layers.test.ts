import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";

import { CARGO_TOML } from "../__fixtures__/rustProject.js";
import { WEB_PACK, WEB_ROUTER } from "../__fixtures__/webWords.js";
import { extractRustProject } from "../extractProject.js";
import { discoverRustProject } from "../project.js";

import type { LibraryWrapper } from "@suss/extractor";
import type { RustPack } from "../pack.js";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** Everything the made-up crate `wrap` exports that has this name. */
const listed = (
  name: string,
  mayAlso?: LibraryWrapper["mayAlso"],
): LibraryWrapper => ({
  module: "wrap",
  name,
  versions: { library: "wrap", versions: ">=1.0.0 <2.0.0" },
  refuses: [],
  ...(mayAlso === undefined ? {} : { mayAlso }),
});

const { layers: _, ...WITHOUT_LAYER_WORDS }: RustPack = {
  ...WEB_PACK,
  routes: [
    {
      table: {
        ...WEB_ROUTER,
        roots: { ...WEB_ROUTER.roots, children: { in: "chain" } },
        roles: {
          ...WEB_ROUTER.roles,
          layer: {
            role: "wraps",
            wrappers: { from: 0 },
            covers: "earlier",
          },
        },
      },
    },
  ],
};

const LAYERED: RustPack = {
  ...WITHOUT_LAYER_WORDS,
  layers: {
    kind: "layer",
    listed: [
      listed("Trace"),
      listed("Limit", {
        because: "the body may be too large",
        statuses: [413],
      }),
      { ...listed("*"), module: "wrap::quiet" },
    ],
    builders: [
      { starts: ["wrap::Stack::new"], adds: ["layer"], handsOn: ["trace"] },
    ],
  },
};

const USES = [
  "use axum::{Router, routing::get};",
  "use wrap::{from_fn, from_fn_with_state, quiet, Limit, Stack, Trace};",
  "async fn at() {}",
];

/** The layers of each route, outermost first: the statuses one may send, or `?` for one suss didn't read. */
async function layersOf(
  lines: readonly string[],
  pack: RustPack = LAYERED,
): Promise<string[][]> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-rust-layers-")),
  );
  roots.push(root);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(
    path.join(root, "Cargo.toml"),
    `${CARGO_TOML}\n[dependencies]\naxum = "0.8"\nwrap = "1"\n`,
  );
  fs.writeFileSync(
    path.join(root, "src/main.rs"),
    [...USES, ...lines, ""].join("\n"),
  );
  const { summaries } = await extractRustProject({
    project: discoverRustProject(root),
    packs: [pack],
  });
  return summaries.map((one) =>
    (readWrapperMetadata(one)?.applied ?? []).map(
      ({ name, library }) =>
        `${name} ${library?.mayAlso?.statuses?.join() ?? "?"}`,
    ),
  );
}

/** The layers of one route that's given this one. */
const layersIn = async (
  layer: string,
  ...items: readonly string[]
): Promise<string[] | undefined> =>
  (
    await layersOf([
      ...items,
      `fn app() -> Router { Router::new().route("/a", get(at)).layer(${layer}) }`,
    ])
  )[0];

describe("the layers around a route", () => {
  it("have the statuses the pack lists, and aren't mentioned when they send nothing", async () => {
    expect(
      await layersOf([
        "fn app() -> Router {",
        '    Router::new().route("/a", get(at))',
        "        .layer(Limit::new(4))",
        "        .layer(Trace::new().level(2))",
        "        .layer(quiet::Any)",
        "        .layer(from_fn(auth))",
        '        .route("/b", get(at))',
        "}",
      ]),
    ).toEqual([["from_fn(auth) ?", "Limit::new(4) 413"], []]);
  });

  it("aren't read for a pack that says nothing about them", async () => {
    expect(
      await layersOf(
        [
          'fn app() -> Router { Router::new().route("/a", get(at)).layer(from_fn(auth)) }',
        ],
        WITHOUT_LAYER_WORDS,
      ),
    ).toEqual([[]]);
  });

  it("are read one by one in a tuple and in a builder, whose other methods went unread", async () => {
    expect(await layersIn("(Trace::new(), Limit::new(4), Own)")).toEqual([
      "Limit::new(4) 413",
      "Own ?",
    ]);
    expect(
      await layersIn(
        "Stack::new().layer(from_fn(auth)).clone().trace().load_shed().layer((Limit::new(4), Trace::new()))",
      ),
    ).toEqual(["from_fn(auth) ?", "load_shed ?", "Limit::new(4) 413"]);
  });

  it("are followed through variables, and through a function by the type it returns", async () => {
    expect(
      await layersOf([
        "fn limit() -> Limit { made(4) }",
        "fn own() -> Own { Own }",
        "fn untyped() { }",
        "fn app() -> Router {",
        "    let trace = Trace::new();",
        "    let stack = Stack::new().layer(trace.clone()).layer(limit());",
        '    Router::new().route("/a", get(at)).layer(untyped()).layer(own()).layer(stack)',
        "}",
      ]),
    ).toEqual([["limit() 413", "own() ?", "untyped() ?"]]);
  });

  it("have a short name, with the function that a long call was given last", async () => {
    const long = "a_state_with_a_name_that_takes_most_of_the_line";

    expect(
      await layersIn(`from_fn_with_state(${long}, limits::slow_down)`),
    ).toEqual(["from_fn_with_state(..., limits::slow_down) ?"]);
    expect(await layersIn(`from_fn_with_state(auth, ${long}.clone())`)).toEqual(
      ["from_fn_with_state(...) ?"],
    );
    expect(
      await layersIn(`Limits::new(4).with_the_state_of_the_app(${long})`),
    ).toEqual(["Limits::new(4) ?"]);
    expect(await layersIn(`Own { state: ${long}, most: 4 }`)).toEqual([
      "Own { state: a_state_with_a_name_that_takes_most_of_the_line... ?",
    ]);
  });

  it("are one unread layer when builders are nested deeper than suss follows", async () => {
    const nested = (depth: number): string =>
      depth === 0 ? "Trace::new()" : `(${nested(depth - 1)},)`;

    expect(await layersIn(nested(8))).toEqual([]);
    expect(await layersIn(nested(9))).toEqual(["Trace::new() ?"]);
  });
});
