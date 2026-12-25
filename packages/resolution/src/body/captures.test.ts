import { expect, it } from "vitest";

import { CapturesInFile } from "./captures.js";
import { MadeBody } from "./madeBody.js";

const bodyIn = (around: MadeBody | string): MadeBody =>
  new MadeBody({
    kind: typeof around === "string" ? "file" : "function",
    startsAt: 0,
    around,
    takesListApart: false,
    starts: "atTheCall",
    isAsync: false,
    contents: () => ({
      receiver: null,
      parameters: [],
      returnType: null,
      steps: [],
    }),
  });

it("counts a use for every body up to the one with the variable", () => {
  const file = bodyIn("a.py");
  const outer = bodyIn(file);
  const inner = bodyIn(outer);
  const ofFile = file.declare("limit");
  const ofOuter = outer.declare("total");
  const captures = new CapturesInFile();
  captures.readIn(inner, ofFile);
  captures.readIn(inner, ofFile);
  captures.writtenIn(inner, ofOuter);
  captures.readIn(outer, ofOuter);
  captures.readIn(inner, {
    name: "print",
    declaredBy: "outside",
    nth: 0,
    isMember: false,
  });

  expect(captures.of(inner)).toEqual({ reads: [ofFile], writes: [ofOuter] });
  expect(captures.of(outer)).toEqual({ reads: [ofFile], writes: [] });
  expect(captures.of(file)).toEqual({ reads: [], writes: [] });
});
