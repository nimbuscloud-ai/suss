/** A parsed tree for tests that don't load a grammar. The parts are written out, as tree-sitter would list them. */

import type { TreeSitterCursor, TreeSitterTree } from "../mirroredTree.js";

export interface Fake {
  type: string;
  start: number;
  end: number;
  named?: boolean;
  field?: string;
  missing?: boolean;
  children?: Fake[];
}

const allIn = (node: Fake): Fake[] => [
  node,
  ...(node.children ?? []).flatMap(allIn),
];

/** A tree-sitter tree as far as the copy reads one. */
export function fakeTree(
  root: Fake,
): TreeSitterTree & { deleted: boolean; delete(): void } {
  const all = allIn(root);
  const types = ["", ...new Set(all.map(({ type }) => type))];
  const fields = [null, ...new Set(all.flatMap(({ field }) => field ?? []))];
  const tokens = new Set(
    all.filter(({ named }) => named === false).map(({ type }) => type),
  );
  const tree = {
    deleted: false,
    language: {
      types,
      fields,
      nodeTypeIsNamed: (typeId: number) => !tokens.has(types[typeId] ?? ""),
    },
    walk(): TreeSitterCursor {
      const path: Array<{ node: Fake; index: number }> = [
        { node: root, index: 0 },
      ];
      const here = () => (path[path.length - 1] as { node: Fake }).node;
      return {
        get nodeTypeId() {
          return types.indexOf(here().type);
        },
        get currentFieldId() {
          return fields.indexOf(here().field ?? null);
        },
        get startIndex() {
          return here().start;
        },
        get endIndex() {
          return here().end;
        },
        get nodeIsMissing() {
          return here().missing === true;
        },
        gotoFirstChild() {
          const first = here().children?.[0];
          if (first === undefined) {
            return false;
          }
          path.push({ node: first, index: 0 });
          return true;
        },
        gotoNextSibling() {
          if (path.length < 2) {
            return false;
          }
          const at = path[path.length - 1] as { node: Fake; index: number };
          const parent = (path[path.length - 2] as { node: Fake }).node;
          const next = parent.children?.[at.index + 1];
          if (next === undefined) {
            return false;
          }
          path[path.length - 1] = { node: next, index: at.index + 1 };
          return true;
        },
        gotoParent() {
          if (path.length < 2) {
            return false;
          }
          path.pop();
          return true;
        },
        delete() {},
      };
    },
    delete() {
      tree.deleted = true;
    },
  };
  return tree;
}
