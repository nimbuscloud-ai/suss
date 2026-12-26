import { describe, expect, it } from "vitest";

import { raiseLeaves } from "@suss/extractor";

import { children, field } from "./ast.js";
import { handlersIn } from "./caughtBy.js";
import { classRaisedBy } from "./exceptionClasses.js";
import { returnTerminal } from "./exits.js";
import { parsePython } from "./parser.js";
import { factsForFile } from "./project.js";
import { bindModule } from "./scope.js";

import type { PyStatusCall, PythonPack } from "./pack.js";
import type { PyNode } from "./parser.js";

const CALLS: Record<string, PyStatusCall> = {
  HTTPError: { callee: "web.HTTPError", statusArgument: 0 },
  abort: {
    callee: "web.abort",
    statusArgument: 0,
    raises: true,
    raisedClass: "web.base.BaseError",
  },
  unlisted: { callee: "web.Unlisted", statusArgument: 0 },
};

const PACK = {
  name: "web",
  protocol: "http",
  discovery: [
    {
      responseStatusCalls: Object.values(CALLS),
      libraryExceptions: {
        "web.base.BaseError": { alsoAt: ["web.BaseError"] },
        "web.HTTPError": { extends: "web.base.BaseError" },
        "web.NotFound": { extends: "web.base.BaseError", status: 404 },
        "web.Gone": { extends: "web.base.BaseError", status: 410 },
      },
    },
  ],
} as unknown as PythonPack;

const IMPORTS = `
import asyncio
import contextlib
from contextlib import suppress
import web
from web import BaseError, HTTPError, NotFound, abort
from web.base import BaseError as Base
from other import OtherError
from .local import Local
LISTED = (KeyError, HTTPError)
Alias = HTTPError
class Own(HTTPError):
    pass
`;

interface Asked {
  /** Which library call the code under test makes. */
  call?: keyof typeof CALLS;
  status?: number | null;
  arrival?: "thrown" | "rejected";
}

/** Whether what `read()` raises gets out of a function with this body. */
async function leaves(body: string, asked: Asked = {}): Promise<string> {
  const indented = body
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
  const tree = await parsePython(
    `${IMPORTS}\nasync def view(given):\n${indented}\n`,
  );
  const root = tree.rootNode as unknown as PyNode;
  const facts = factsForFile({
    file: "/app/main.py",
    root,
    module: bindModule(root),
    packs: [PACK],
  });
  const view = root
    .descendantsOfType("function_definition")
    .find((one) => one !== null && field(one, "name")?.text === "view");
  const block = field(view as PyNode, "body") as PyNode;
  const read = block
    .descendantsOfType("call")
    .find((one) => one !== null && children(one)[0]?.text === "read") as PyNode;
  const raised = classRaisedBy(
    CALLS[asked.call ?? "HTTPError"] as PyStatusCall,
    asked.status ?? null,
    facts,
  );
  const caughtBy = handlersIn(block, facts)
    .around(read)
    .map(({ rejected, thrown, ...one }) => {
      const seen = asked.arrival === "rejected" ? rejected : thrown;
      return seen === undefined ? one : { ...one, thrown: seen };
    });
  return raiseLeaves({
    terminal: returnTerminal(null, { start: 1, end: 1 }),
    raised,
    caughtBy: [caughtBy],
  });
}

describe("what a handler in Python stops", () => {
  it.each([
    ["no", "try:\n  read()\nexcept HTTPError:\n  pass"],
    ["no", "try:\n  read()\nexcept web.HTTPError:\n  pass"],
    ["no", "try:\n  read()\nexcept BaseError:\n  pass"],
    ["no", "try:\n  read()\nexcept web.BaseError:\n  pass"],
    ["no", "try:\n  read()\nexcept Base as error:\n  pass"],
    ["no", "try:\n  read()\nexcept Exception:\n  pass"],
    ["no", "try:\n  read()\nexcept BaseException:\n  pass"],
    ["no", "try:\n  read()\nexcept:\n  pass"],
    ["no", "try:\n  read()\nexcept* HTTPError:\n  pass"],
    ["no", "try:\n  read()\nexcept (KeyError, HTTPError) as error:\n  pass"],
    ["no", "try:\n  read()\nexcept (KeyError, *[HTTPError]):\n  pass"],
    ["no", "try:\n  read()\nexcept LISTED:\n  pass"],
    ["no", "try:\n  read()\nexcept (OSError, *LISTED):\n  pass"],
    ["no", "try:\n  read()\nexcept Alias:\n  pass"],
    ["no", "try:\n  read()\nexcept KeyError:\n  1\nexcept HTTPError:\n  2"],
    ["no", "caught = HTTPError\ntry:\n  read()\nexcept caught:\n  pass"],
    ["yes", "try:\n  read()\nexcept KeyError:\n  pass"],
    ["yes", "try:\n  read()\nexcept (KeyError, ValueError):\n  pass"],
    ["yes", "try:\n  read()\nexcept NotFound:\n  pass"],
    ["yes", "try:\n  read()\nexcept Own:\n  pass"],
    ["yes", "try:\n  read()\nexcept OtherError:\n  pass"],
    ["yes", "try:\n  read()\nexcept asyncio.TimeoutError:\n  pass"],
    ["maybe", "try:\n  read()\nexcept Local:\n  pass"],
    ["maybe", "try:\n  read()\nexcept given:\n  pass"],
    ["maybe", "try:\n  read()\nexcept self.errors:\n  pass"],
    ["maybe", "try:\n  read()\nexcept (KeyError, given):\n  pass"],
    ["no", "try:\n  read()\nexcept (given, HTTPError):\n  pass"],
    ["yes", "try:\n  save()\nexcept HTTPError:\n  read()"],
    ["yes", "try:\n  save()\nexcept HTTPError:\n  1\nelse:\n  read()"],
    ["yes", "try:\n  save()\nexcept HTTPError:\n  1\nfinally:\n  read()"],
    [
      "no",
      "try:\n  try:\n    read()\n  except KeyError:\n    1\nexcept HTTPError:\n  2",
    ],
    ["no", "with suppress(HTTPError):\n  read()"],
    ["no", "with suppress(KeyError, HTTPError):\n  read()"],
    ["no", "with contextlib.suppress(*LISTED):\n  read()"],
    ["no", "with open(x) as f, suppress(Exception):\n  read()"],
    ["yes", "with suppress(KeyError):\n  read()"],
    ["yes", "with suppress(HTTPError) as s, read():\n  pass"],
    ["yes", "with open(read()) as f:\n  pass"],
    ["no", "try:\n  [read() for x in y]\nexcept HTTPError:\n  pass"],
    ["no", "try:\n  list(read() for x in y)\nexcept HTTPError:\n  pass"],
    ["maybe", "try:\n  z = (read() for x in y)\nexcept HTTPError:\n  pass"],
    ["maybe", "try:\n  later(lambda: read())\nexcept HTTPError:\n  pass"],
  ])("lets %s out of %j", async (answer, body) => {
    expect(await leaves(body)).toBe(answer);
  });

  it.each([
    ["yes", "raise"],
    ["yes", "raise e"],
    ["yes", "raise (e)"],
    ["yes", "raise e from None"],
    ["yes", "raise e.with_traceback(t)"],
    ["yes", "raise type(e)('why')"],
    ["yes", "raise e.__class__('why')"],
    ["yes", "log(e)\nraise  # again"],
    ["yes", "for x in y:\n  if x:\n    continue\nraise"],
    ["no", "raise Own(404)"],
    ["no", "raise Own(404) from e"],
    ["no", "raise HTTPError(409)"],
    ["no", "raise str(e)"],
    ["no", "e = Own()\nraise e"],
    ["maybe", "e = wrap(e)\nraise e"],
    ["maybe", "e = e.__cause__ or e\nraise e"],
    ["no", "e: Error = Own()\nraise e"],
    ["no", "if (e := Own()):\n  raise e"],
    ["no", "for e in y:\n  raise e"],
    ["no", "with other() as e:\n  raise e"],
    ["no", "pass"],
    ["no", "return 1"],
    ["no", "abort(404)\nraise"],
    ["maybe", "if x:\n  abort(404)\nraise"],
    ["maybe", "if x:\n  raise"],
    ["maybe", "x and abort(404)\nraise"],
    ["maybe", "if x:\n  return 1\nraise"],
    ["maybe", "if e.status_code == 404:\n  return 1\nraise"],
    ["yes", "if isinstance(e, HTTPError):\n  raise"],
    ["yes", "if isinstance(e, (KeyError, BaseError)):\n  raise"],
    ["no", "if isinstance(e, KeyError):\n  raise"],
    ["no", "if not isinstance(e, HTTPError):\n  raise"],
    ["yes", "if not isinstance(e, KeyError):\n  raise"],
    ["yes", "if isinstance(e, KeyError):\n  return 1\nraise"],
    ["no", "if isinstance(e, HTTPError):\n  return 1\nraise"],
    ["yes", "if isinstance(e, KeyError) or isinstance(e, HTTPError):\n  raise"],
    [
      "no",
      "if (isinstance(e, KeyError) and isinstance(e, HTTPError)):\n  raise",
    ],
    ["maybe", "if isinstance(e, HTTPError) and x:\n  raise"],
    ["no", "if isinstance(e, KeyError) and x:\n  raise"],
    ["maybe", "if isinstance(e, given):\n  raise"],
    ["maybe", "if isinstance(other, HTTPError):\n  raise"],
    ["maybe", "if type(e) is HTTPError:\n  raise"],
    ["yes", "match e:\n  case HTTPError():\n    raise"],
    ["yes", "match e:\n  case KeyError() | HTTPError():\n    raise"],
    ["yes", "match e:\n  case BaseError() as known:\n    raise"],
    ["no", "match e:\n  case KeyError():\n    raise"],
    ["no", "match e:\n  case HTTPError():\n    pass\n  case _:\n    raise"],
    ["yes", "match e:\n  case KeyError():\n    pass\n  case _:\n    raise"],
    ["maybe", "match e:\n  case HTTPError(status=404):\n    raise"],
    ["maybe", "match e:\n  case web.HTTPError():\n    raise"],
    ["maybe", "match e:\n  case HTTPError() if x:\n    raise"],
    ["maybe", "match other:\n  case HTTPError():\n    raise"],
    ["no", "try:\n  save()\nexcept KeyError:\n  raise"],
    ["no", "try:\n  save()\nexcept KeyError as other:\n  raise other"],
    ["yes", "try:\n  save()\nexcept KeyError:\n  raise e\nraise"],
    ["maybe", "try:\n  raise e\nexcept HTTPError:\n  pass"],
    ["maybe", "with suppress(HTTPError):\n  raise"],
    ["no", "def again():\n  raise e"],
    ["no", "try:\n  raise\nfinally:\n  return 1"],
    ["maybe", "try:\n  raise\nfinally:\n  if x:\n    return 1"],
  ])("lets %s out of an except that runs %j", async (answer, handler) => {
    const body = handler
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n");
    expect(
      await leaves(`try:\n  read()\nexcept Exception as e:\n${body}`),
    ).toBe(answer);
  });

  it.each([
    ["yes", "log()"],
    ["no", "return 1"],
    ["maybe", "if x:\n    return 1"],
    ["yes", "for x in y:\n    continue"],
  ])("lets %s out of a finally that runs %j", async (answer, cleanup) => {
    expect(await leaves(`try:\n  read()\nfinally:\n  ${cleanup}`)).toBe(answer);
  });

  it("does not let an error out of a finally that leaves the loop around it", async () => {
    expect(
      await leaves("for x in y:\n  try:\n    read()\n  finally:\n    break"),
    ).toBe("no");
  });

  it("lets one out of an except whose continue tries again, when another path raises", async () => {
    expect(
      await leaves(
        "while True:\n  try:\n    read()\n  except HTTPError:\n    if again():\n      continue\n    raise",
      ),
    ).toBe("maybe");
  });

  it.each(["continue", "break"])(
    "lets one out of an except that keeps the error and leaves with %s",
    async (jump) => {
      const loop = `for x in items:\n  try:\n    read()\n  except Exception as e:\n    err = e\n    ${jump}`;
      expect(await leaves(`err = None\n${loop}\nif err:\n  raise err`)).toBe(
        "maybe",
      );
    },
  );

  it.each([
    ["yes", "err = e\nraise err", "", ""],
    ["yes", "err = e", "if err is not None:\n  raise err", ""],
    ["yes", "err = err or e", "if not err:\n  return 1\nraise err", ""],
    ["yes", "err = e", "if err and err is not None:\n  raise err", ""],
    ["maybe", "err = e", "if x:\n  return 1\nif err:\n  raise err", ""],
    ["maybe", "err = e", "if err and x:\n  raise err", ""],
    ["maybe", "if x:\n  err = e", "if err:\n  raise err", ""],
    ["maybe", "err = e", "if err:\n  raise err", "err = wrap(err)"],
    ["no", "err = e", "if err:\n  raise HTTPError(409)", ""],
    ["no", "log(e)", "if err:\n  raise err", ""],
  ])(
    "lets %s out of an except that keeps the error with %j, then runs %j",
    async (answer, handler, after, before) => {
      const indent = (lines: string, by: string) =>
        lines
          .split("\n")
          .map((line) => `${by}${line}`)
          .join("\n");
      const body = [
        "err = None",
        ...(before === "" ? [] : [before]),
        "try:",
        "  read()",
        "except Exception as e:",
        indent(handler, "  "),
        ...(after === "" ? [] : [after]),
      ].join("\n");
      expect(await leaves(body)).toBe(answer);
    },
  );

  it("goes by the class the library raises for the status a call states", async () => {
    const under = (listed: string, asked: Asked) =>
      leaves(`try:\n  read()\nexcept ${listed}:\n  pass`, {
        call: "abort",
        ...asked,
      });
    expect(await under("NotFound", { status: 404 })).toBe("no");
    expect(await under("BaseError", { status: 404 })).toBe("no");
    expect(await under("NotFound", { status: 410 })).toBe("yes");
    expect(await under("KeyError", { status: 410 })).toBe("yes");
    expect(await under("BaseError", { status: null })).toBe("no");
    expect(await under("NotFound", { status: null })).toBe("maybe");
    // A class of one library may be under Python's own classes, as
    // werkzeug's BadRequestKeyError is under KeyError, but not another's.
    expect(await under("KeyError", { status: null })).toBe("maybe");
    expect(await under("OtherError", { status: 499 })).toBe("yes");
  });

  it("knows only that a class no pack lists is an exception, from the library its path starts with", async () => {
    const under = (listed: string) =>
      leaves(`try:\n  read()\nexcept ${listed}:\n  pass`, {
        call: "unlisted",
      });
    expect(await under("Exception")).toBe("no");
    expect(await under("HTTPError")).toBe("maybe");
    expect(await under("KeyError")).toBe("maybe");
    expect(await under("OtherError")).toBe("yes");
  });

  it.each([
    ["no", "await read()"],
    ["no", "return await read()"],
    ["no", "x = (await read())"],
    ["no", "x = await asyncio.gather(read(), other())"],
    ["no", "x = await asyncio.gather(*[read() for x in y])"],
    ["no", "x = [await read() for x in y]"],
    ["no", "x = asyncio.run(read())"],
    ["no", "x = loop.run_until_complete(asyncio.wait_for(read(), 5))"],
    ["yes", "return read()"],
    ["yes", "return (read())"],
    ["yes", "read()"],
    ["maybe", "x = read()"],
    ["maybe", "x = asyncio.create_task(read())"],
    ["maybe", "return asyncio.gather(read())"],
    ["maybe", "later(lambda: read())"],
  ])(
    "lets %s of a coroutine's error out of a try that runs %j",
    async (answer, statement) => {
      expect(
        await leaves(`try:\n  ${statement}\nexcept HTTPError:\n  pass`, {
          arrival: "rejected",
        }),
      ).toBe(answer);
    },
  );

  it.each([
    ["no", "rejected", "return_exceptions=True"],
    ["yes", "rejected", "return_exceptions=False"],
    ["yes", "rejected", "loop=None"],
    ["yes", "thrown", "return_exceptions=True"],
  ] as const)(
    "lets %s out of a gather when the error is %s and it is called with %s",
    async (answer, arrival, keyword) => {
      expect(
        await leaves(`await asyncio.gather(read(), ${keyword})`, { arrival }),
      ).toBe(answer);
    },
  );
});
