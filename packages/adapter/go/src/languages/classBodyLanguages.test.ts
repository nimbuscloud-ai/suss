/**
 * The Go copy of the CLI's cross-language test of a class-body
 * declaration. Go writes no class body: a struct declares fields, and its
 * methods are written outside it, so the declaration reads no class in a
 * Go file, even one that embeds the library's type the way another
 * language extends a base.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  association,
  callback,
  classBody,
  declareClassBodies,
  definesMethod,
} from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

const GATED = classBody({
  calls: {
    links: association({ name: { at: 0 }, plural: true }),
    runs: callback({ methods: { from: 0 }, events: ["save", "destroy"] }),
    defines: definesMethod({ name: { at: 0 }, body: { at: 1 } }),
  },
  in: [{ from: ["example.com/lib"], named: ["Model"] }],
});

const MODELS = `package models

import "example.com/lib"

type Account struct {
	lib.Model
	Items []string
}

func (a *Account) Save() {}

type Plain struct{}
`;

afterAll(removePackProjects);

describe("a class-body declaration, read from Go", () => {
  it("reads no class, since Go writes no class body", async () => {
    const at = await packProject({ "models/models.go": MODELS });

    expect(declareClassBodies(GATED, at.module("models/models.go"))).toEqual(
      [],
    );
  });
});
