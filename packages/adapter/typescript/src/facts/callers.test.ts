// What the store says about the callers of a function. A file that calls
// one is only read once somebody asks, so each program has two files.

import { Node } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { factSourceFor, statedFactKey } from "../resolve/factSource.js";
import { ResolutionStore } from "./store.js";

const STOCK = `
  export function stock(id: string, size = 3) { return [id, size]; }
  export function retried(run: () => void) { run(); }
  export class Shelf {
    constructor(readonly size: number) {}
    count(id: string) { return id; }
    empty() { return this.size === 0; }
  }
`;

const APP = `
  import { retried, Shelf, stock as fill } from "./stock";
  function refresh() { fill("plum"); }
  retried(refresh);
  new Shelf(4).count("pear");
  export function audit(shelf: any) { shelf.empty(); }
`;

function program() {
  const project = createTestProject();
  const [stock, app] = [
    project.createSourceFile("/src/stock.ts", STOCK),
    project.createSourceFile("/src/app.ts", APP),
  ];
  const store = new ResolutionStore();
  const nodes = [stock, app].flatMap((file) => file.getDescendants());
  const only = (isIt: (node: Node) => boolean): Node => {
    const [found] = nodes.filter(isIt);
    if (found === undefined) {
      throw new Error("the program has no such node");
    }
    return found;
  };
  return {
    store,
    callers: factSourceFor(store).callers,
    maker: only(Node.isConstructorDeclaration),
    functionCalled: (name: string) =>
      only(
        (node) =>
          (Node.isFunctionDeclaration(node) ||
            Node.isMethodDeclaration(node)) &&
          node.getName() === name,
      ),
    callWritten: (text: string) =>
      only((node) => Node.isCallExpression(node) && node.getText() === text),
    textOf: (key: string) =>
      only((node) => statedFactKey(node, store) === key).getText(),
    keyOf: (node: Node) => statedFactKey(node, store),
  };
}

describe("the callers of a function", () => {
  it("are found in another file, under another name and by `new`", () => {
    const { store, maker, functionCalled, textOf } = program();
    const asked = [
      functionCalled("stock"),
      functionCalled("refresh"),
      functionCalled("count"),
      maker,
    ];
    const found = [...store.callersOf(asked).values()].map((callers) =>
      callers.map(({ call }) => textOf(call)),
    );
    expect(found).toEqual([
      ['fill("plum")'],
      ["run()"],
      ['new Shelf(4).count("pear")'],
      ["new Shelf(4)"],
    ]);
  });

  it("may be more than those found when a call by its name is on an unknown object", () => {
    const { callers, functionCalled, keyOf } = program();
    const empty = keyOf(functionCalled("empty"));
    const stock = keyOf(functionCalled("stock"));
    expect([...(callers?.callersOf([empty, stock]).keys() ?? [])]).toEqual([
      empty,
      stock,
    ]);
    expect(callers?.mayHaveUnreadCallers(empty)).toBe(true);
    expect(callers?.mayHaveUnreadCallers(stock)).toBe(false);
  });
});

describe("a call", () => {
  it("runs a function and passes an argument, or leaves a default in place", () => {
    const { store, functionCalled, callWritten, keyOf, textOf } = program();
    const call = keyOf(callWritten('fill("plum")'));
    const arrivals = store.arrivalsAt([call]).get(call);
    expect(arrivals?.functions).toEqual([keyOf(functionCalled("stock"))]);
    expect([...(arrivals?.given.values() ?? [])].flat().map(textOf)).toEqual([
      '"plum"',
    ]);
    expect(
      [...(arrivals?.byDefault.values() ?? [])].flat().map(textOf),
    ).toEqual(["3"]);
  });

  it("of a parameter runs what each caller of the function passes", () => {
    const { callers, functionCalled, callWritten, keyOf } = program();
    const inner = keyOf(callWritten("run()"));
    const check = callers?.calleeChecksAt([inner]).get(inner);
    expect(check?.certain).toEqual([]);
    expect(check?.from.map(({ of }) => of)).toEqual([
      [keyOf(functionCalled("retried"))],
    ]);

    const call = keyOf(callWritten("retried(refresh)"));
    const parameter = check?.from[0]?.parameter ?? "";
    expect(
      callers?.calleesPassedAt([{ call, parameter, method: null }]),
    ).toEqual([
      {
        passedOn: null,
        functions: [keyOf(functionCalled("refresh"))],
        isComplete: true,
      },
    ]);
  });
});
