import { describe, expect, it } from "vitest";

import {
  canRunBefore,
  type FieldWrite,
  resolvedFieldWrites,
  type UnitSyntax,
  withoutFieldsSetBefore,
} from "./writtenFields.js";

import type { WrittenRead } from "./testedReads.js";

interface FakeNode {
  readonly id: number;
  readonly start: number;
  readonly end: number;
  readonly parent: FakeNode | null;
  readonly loop?: boolean;
  readonly later?: boolean;
}

const syntax: UnitSyntax<FakeNode> = {
  parentOf: (node) => node.parent,
  idOf: (node) => node.id,
  startOf: (node) => node.start,
  endOf: (node) => node.end,
  isLoop: (node) => node.loop === true,
  runsLater: (node) => node.later === true,
};

const root: FakeNode = { id: 0, start: 0, end: 1000, parent: null };

const at = (
  id: number,
  start: number,
  end: number,
  parent: FakeNode = root,
): FakeNode => ({ id, start, end, parent });

const read = (node: FakeNode, path: string[]): WrittenRead<FakeNode> => ({
  node,
  read: { path },
});

describe("resolvedFieldWrites", () => {
  it("resolves target places onto relative segments and drops targets outside the response", () => {
    const bodyTarget = at(1, 10, 14);
    const otherTarget = at(2, 20, 25);
    const writeA = at(3, 10, 20);
    const writeB = at(4, 20, 30);
    const resolved = resolvedFieldWrites(
      [
        {
          node: writeA,
          target: bodyTarget,
          segments: [["localTag"], ["meta", "tag"]],
        },
        {
          node: writeB,
          target: otherTarget,
          segments: [["ignored"]],
          onlyWhenMissing: true,
        },
      ],
      (target) => (target === bodyTarget ? [["json"]] : []),
    );
    expect(resolved).toEqual([
      {
        node: writeA,
        paths: [
          ["json", "localTag"],
          ["json", "meta", "tag"],
        ],
        onlyWhenMissing: false,
      },
    ]);
  });
});

describe("canRunBefore", () => {
  it("returns false for a read inside the write itself and for a read before a straight-line write", () => {
    const write = at(1, 20, 40);
    const rhsRead = at(2, 30, 38, write);
    const earlierRead = at(3, 5, 15);
    const laterRead = at(4, 45, 55);

    expect(canRunBefore(syntax, root, write, rhsRead)).toBe(false);
    expect(canRunBefore(syntax, root, write, earlierRead)).toBe(false);
    expect(canRunBefore(syntax, root, write, laterRead)).toBe(true);
  });

  it("returns true when write and read share an enclosing loop, and false when only the write is in a loop", () => {
    const loop: FakeNode = {
      id: 10,
      start: 50,
      end: 150,
      parent: root,
      loop: true,
    };
    const otherLoop: FakeNode = {
      id: 11,
      start: 10,
      end: 40,
      parent: root,
      loop: true,
    };
    const writeInLoop = at(12, 100, 120, loop);
    const earlierInSameLoop = at(13, 60, 80, loop);
    const readBeforeLoop = at(14, 15, 25, otherLoop);

    expect(canRunBefore(syntax, root, writeInLoop, earlierInSameLoop)).toBe(
      true,
    );
    expect(canRunBefore(syntax, root, writeInLoop, readBeforeLoop)).toBe(false);
  });

  it("returns true when an earlier read sits in a different callback/block than the write", () => {
    const callback: FakeNode = {
      id: 20,
      start: 10,
      end: 40,
      parent: root,
      later: true,
    };
    const readInCallback = at(21, 15, 30, callback);
    const writeAfterCallback = at(22, 50, 70, root);
    const writeInSameCallback = at(23, 32, 38, callback);

    expect(canRunBefore(syntax, root, writeAfterCallback, readInCallback)).toBe(
      true,
    );
    expect(
      canRunBefore(syntax, root, writeInSameCallback, readInCallback),
    ).toBe(false);
  });
});

describe("withoutFieldsSetBefore", () => {
  it("keeps all reads unchanged when there are no writes", () => {
    const reads = [read(at(1, 10, 15), ["json", "title"])];
    expect(withoutFieldsSetBefore(reads, [], syntax, root, 1)).toEqual(reads);
  });

  it("drops a read of a field overwritten earlier and keeps reads of other fields or earlier reads", () => {
    const rBefore = read(at(1, 1, 5), ["json", "localTag"]);
    const rTitle = read(at(2, 30, 35), ["json", "title"]);
    const rAfter = read(at(3, 40, 45), ["json", "localTag"]);
    const rNested = read(at(4, 50, 55), ["json", "meta", "extra"]);
    const rBody = read(at(5, 60, 65), ["json"]);
    const writes: FieldWrite<FakeNode>[] = [
      {
        node: at(6, 10, 20),
        paths: [
          ["json", "localTag"],
          ["json", "meta"],
        ],
      },
      { node: at(7, 10, 20), paths: [["json"]] },
    ];
    expect(
      withoutFieldsSetBefore(
        [rBefore, rTitle, rAfter, rNested, rBody],
        writes,
        syntax,
        root,
        1,
      ),
    ).toEqual([rBefore, rTitle, rBody]);
  });

  it("matches defaulting writes (`onlyWhenMissing`) only on the exact path", () => {
    const rExact = read(at(1, 30, 35), ["json", "nested"]);
    const rChild = read(at(2, 40, 45), ["json", "nested", "missing"]);
    const writes: FieldWrite<FakeNode>[] = [
      {
        node: at(3, 10, 20),
        paths: [["json", "nested"]],
        onlyWhenMissing: true,
      },
    ];
    expect(
      withoutFieldsSetBefore([rExact, rChild], writes, syntax, root, 1),
    ).toEqual([rChild]);
  });
});
