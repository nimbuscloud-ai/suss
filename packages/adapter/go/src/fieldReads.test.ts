import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { ROUTE_PACKS } from "./__fixtures__/routePacks.js";
import { fieldReads } from "./fieldReads.js";
import { nameUses } from "./nameUses.js";
import { fieldsOf, goRouterTypes } from "./routerTypes.js";

afterAll(removePackProjects);

const [CHI] = ROUTE_PACKS.chi.flatMap(({ routes = [] }) => routes);

const PROGRAM = `package main

import "example.com/chi"

type Kept struct { router chi.Router }

type Other struct { router string }

type Embeds struct { chi.Router }

type Plain struct { name string }

func (p Plain) Get(path string) {}

func use(k Kept, o Other, e Embeds, p Plain) {
	k.router.Get("/kept", nil)
	print(o.router)
	print(unread().router)
	e.Get("/embedded", nil)
	p.Get("/plain")
}
`;

/** The reads over the program, with how many types they worked out. */
async function readsOver(): Promise<{
  reads: ReturnType<typeof fieldReads>;
  typesRead: () => number;
}> {
  const at = await packProject({ "main.go": PROGRAM });
  const files = at.files().map(({ parsed }) => parsed);
  if (CHI === undefined) {
    throw new Error("the chi pack has no route table");
  }

  const { table } = CHI;
  const types = goRouterTypes(files, at.db, table, undefined, () => new Map());
  let count = 0;
  return {
    reads: fieldReads(
      nameUses(files, at.db),
      {
        ...types,
        typeOf: (node, file) => {
          count += 1;
          return types.typeOf(node, file);
        },
      },
      Object.keys(table.roles),
    ),
    typesRead: () => count,
  };
}

describe("the reads of a field", () => {
  it("have the struct each is read off, or null when suss can't tell", async () => {
    const { reads } = await readsOver();
    expect(
      reads
        .of("router")
        .map(({ node, struct }) => [
          node.text,
          struct === null
            ? null
            : fieldsOf(struct).map(({ type }) => type.text),
        ]),
    ).toEqual([
      ["k.router", ["chi.Router"]],
      ["o.router", ["string"]],
      ["unread().router", null],
    ]);
  });

  it("have the calls on a struct that embeds a router, and none on a struct with a method of the same name", async () => {
    const { reads } = await readsOver();
    const start = PROGRAM.indexOf('e.Get("');
    expect(reads.onEmbedded("Router")).toEqual([
      expect.stringMatching(new RegExp(`main\\.go:${start}-${start + 1}$`)),
    ]);
    expect(reads.onEmbedded("router")).toEqual([]);
  });

  it("need each type once, however many routers ask", async () => {
    const { reads, typesRead } = await readsOver();
    for (let router = 0; router < 10; router += 1) {
      reads.of("router");
      reads.onEmbedded("router");
      reads.onEmbedded(`Router${router}`);
    }
    expect(typesRead()).toBe(6);
  });
});
