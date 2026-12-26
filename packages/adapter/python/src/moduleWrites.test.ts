import { describe, expect, it } from "vitest";

import { type ModuleWrite, moduleWrites } from "./moduleWrites.js";
import { parsePython } from "./parser.js";

/** Each write as a short line, with a question mark on one that may not run. */
function described(write: ModuleWrite): string {
  const mark = write.always ? "" : "?";
  if (write.kind === "star") {
    return `* ${write.module}${mark}`;
  }

  if (write.kind === "lists") {
    const names = write.names === null ? "unread" : write.names.join(",");
    return `__all__ ${write.adds ? "+=" : "="} ${names}${mark}`;
  }
  return `${write.kind === "binds" ? "" : "del "}${write.name}${mark}`;
}

async function writesOf(source: string): Promise<string[]> {
  const tree = await parsePython(source);
  return moduleWrites(tree.rootNode).map(described);
}

describe("moduleWrites", () => {
  it.each([
    ["def run(): pass\nclass Job: pass\n", ["run", "Job"]],
    ["@cached\ndef run():\n    inner = 1\n", ["run"]],
    ["import os.path\nimport json as j\n", ["os", "j"]],
    ["from .. import *\nfrom .pkg.mod import *\n", ["* ..", "* .pkg.mod"]],
    ["from a import b, c as d\n", ["b", "d"]],
    ["a = b = 1\nc, (d, *e) = f()\n", ["a", "b", "c", "d", "e"]],
    ["a.b = 1\na[0] = 2\nx: int\ny: int = 1\nz += 1\nrun()\n", ["y"]],
    ["del a, b\ndel c.d\n", ["del a", "del b"]],
    ["for i, j in rows:\n    k = 1\n", ["i?", "j?", "k?"]],
    ["with open(p) as f, lock:\n    g = 1\n", ["f", "g?"]],
    [
      "if a:\n    b = 1\nelif c:\n    d = 1\nelse:\n    while e:\n        f = 1\n",
      ["b?", "d?", "f?"],
    ],
    [
      "try:\n    from a import *\nexcept ImportError:\n    from b import *\nfinally:\n    c = 1\n",
      ["* a?", "* b?", "c?"],
    ],
  ])("lists what %j binds, in order", async (source, expected) => {
    expect(await writesOf(source)).toEqual(expected);
  });

  it.each([
    ["__all__ = ['a', # why\n 'b']\n", ["__all__ = a,b"]],
    ["__all__ = ('a',)\n__all__ += ['b']\n", ["__all__ = a", "__all__ += b"]],
    ["__all__.extend(['a'])\n", ["__all__ += a"]],
    ["__all__.append('a')\n", ["__all__ += a"]],
    ["__all__ = names()\n", ["__all__ = unread"]],
    ["__all__ = ['a', b]\n", ["__all__ = unread"]],
    ["__all__ += sub.__all__\n", ["__all__ += unread"]],
    ["__all__.append(name)\n", ["__all__ += unread"]],
    ["__all__.remove('a')\n", ["__all__ += unread"]],
    ["__all__.clear()\n", ["__all__ += unread"]],
    ["if a:\n    __all__ = ['b']\n", ["__all__ = b?"]],
  ])("reads the names in %j", async (source, expected) => {
    expect(await writesOf(source)).toEqual(expected);
  });
});
