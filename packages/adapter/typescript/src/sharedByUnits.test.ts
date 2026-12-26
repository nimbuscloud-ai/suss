import { Node } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import {
  createDependencySink,
  recordFileDependency,
  withDependencySink,
} from "./depTracking.js";
import { ResolutionStore } from "./facts/store.js";
import { withDefinitions } from "./shapes/definitions.js";
import { shapeFromNodeType } from "./shapes/typeShapes.js";
import { sharedByUnits } from "./sharedByUnits.js";

import type { SourceFile } from "ts-morph";

/** The argument of the first call of `run` in a file. */
function argumentOfRun(file: SourceFile): Node {
  const call = file.getFirstDescendantOrThrow(
    (node): boolean =>
      Node.isCallExpression(node) && node.getExpression().getText() === "run",
  );
  return Node.isCallExpression(call) ? (call.getArguments()[0] ?? call) : call;
}

describe("work that several units share", () => {
  it("is done once, and gives each unit the named types it met", () => {
    const file = createTestProject().createSourceFile(
      "/order.ts",
      `
      interface Order { id: string; total: number }
      declare function run(order: Order): void;
      declare const order: Order;
      run(order);
      `,
    );
    const store = new ResolutionStore();
    let times = 0;
    const read = () =>
      sharedByUnits(store, "order", () => {
        times += 1;
        return shapeFromNodeType(argumentOfRun(file));
      });

    const first = withDefinitions(read);
    const second = withDefinitions(read);

    expect(times).toBe(1);
    expect(second.value).toBe(first.value);
    expect(Object.keys(first.definitions ?? {})).toHaveLength(1);
    expect(second.definitions).toEqual(first.definitions);
    // Outside a unit nobody keeps a table, so the type is spelled out.
    expect(read()).toMatchObject({ type: "record" });
  });

  it("tells each unit which files it read", () => {
    const store = new ResolutionStore();
    const filesOfOneUnit = () => {
      const sink = createDependencySink();
      withDependencySink(sink, () =>
        sharedByUnits(store, "handler", () =>
          recordFileDependency("/refusals.ts"),
        ),
      );
      return [...sink.files];
    };

    expect(filesOfOneUnit()).toEqual(["/refusals.ts"]);
    expect(filesOfOneUnit()).toEqual(["/refusals.ts"]);
  });

  it("is done again when a later question in it brings in another caller", () => {
    const project = createTestProject();
    const mod = project.createSourceFile(
      "/mod.ts",
      `
      declare function run(doc: unknown): void;
      export function go(param: unknown) { run(param); }
      `,
    );
    const main = project.createSourceFile(
      "/main.ts",
      `
      import { go } from "./mod";
      declare function run(doc: unknown): void;
      const NAME = "from main";
      run(NAME);
      go(NAME);
      `,
    );
    const store = new ResolutionStore();
    store.notePossibleCallers([mod]);
    const read = () =>
      sharedByUnits(store, "param", () => {
        const passed = store.resolveWrittenValue(argumentOfRun(mod));
        store.resolveWrittenValue(argumentOfRun(main));
        return passed?.getText() ?? null;
      });

    expect(read()).toBeNull();
    expect(read()).toBe('"from main"');
  });
});
