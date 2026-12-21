/**
 * The Go copy of the CLI's cross-language test of the decorators a
 * definition is written under. Go writes no decorators, so like Ruby it
 * states no `decoratedWith` rows and the module ops list nothing, even
 * for a function a comment directive marks.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

const ORDERS = `package orders

//go:noinline
func List() []string { return nil }

type Orders struct{}

func (o *Orders) Show() string { return "" }
`;

afterAll(removePackProjects);

describe("the decorators a definition is written under, read in Go", () => {
  it("lists nothing, since Go writes no decorators", async () => {
    const at = await packProject({ "orders/orders.go": ORDERS });

    expect(at.module("orders/orders.go").decorated()).toEqual([]);
  });

  it("states no decoratedWith rows", async () => {
    const at = await packProject({ "orders/orders.go": ORDERS });

    expect(at.db.facts("decoratedWith")).toEqual([]);
  });
});
