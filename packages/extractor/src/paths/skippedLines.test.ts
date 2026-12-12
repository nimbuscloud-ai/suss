import { describe, expect, it } from "vitest";

import { linesJumpedOver, skippedBy } from "./skippedLines.js";

import type { JumpSyntax } from "./skippedLines.js";

interface ToyNode {
  readonly name: string;
  readonly parent: ToyNode | null;
  readonly loop?: boolean;
  readonly last: number;
}

const toy = (
  name: string,
  parent: ToyNode | null,
  last: number,
  loop = false,
): ToyNode => ({ name, parent, last, loop });

const TOY: JumpSyntax<ToyNode> = {
  parentOf: (node) => node.parent,
  isLoop: (node) => node.loop === true,
  lastLine: (node) => node.last,
};

describe("linesJumpedOver", () => {
  const body = toy("body", null, 10);

  it("runs from the line after the throw to the end of the try body", () => {
    const test = toy("if", body, 4);
    const thrown = toy("throw", test, 3);

    expect(linesJumpedOver(thrown, (node) => node === body, 10, TOY)).toEqual({
      start: 4,
      end: 10,
    });
  });

  it("starts after the outermost loop the throw is written in", () => {
    const outer = toy("outer", body, 7, true);
    const inner = toy("inner", outer, 6, true);
    const thrown = toy("throw", inner, 5);

    expect(linesJumpedOver(thrown, (node) => node === body, 10, TOY)).toEqual({
      start: 8,
      end: 10,
    });
  });

  it("gives nothing for a throw on the body's last line", () => {
    const thrown = toy("throw", body, 10);

    expect(
      linesJumpedOver(thrown, (node) => node === body, 10, TOY),
    ).toBeUndefined();
  });
});

describe("skippedBy", () => {
  it("lists the lines of each caught throw that has them", () => {
    expect(
      skippedBy([
        { thrown: [], site: "a", surely: true, skipped: { start: 2, end: 3 } },
        { thrown: [], site: "b", surely: false },
      ]),
    ).toEqual({ skipped: [{ start: 2, end: 3 }] });
    expect(skippedBy([])).toEqual({});
  });
});
