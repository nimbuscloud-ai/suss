/**
 * The smallest programs that random runs came down to, and close relatives
 * that show where a mistake starts. A program found in one language is
 * tried in all three.
 */

import type {
  Call,
  Func,
  Keeper,
  Outer,
  Program,
  Statement,
  Text,
  Thing,
} from "./program.js";

const PATH: Text = { kind: "path" };
const OBJECT: Thing = { kind: "object", url: PATH };
const FLAG = { kind: "flag" } as const;

const text = (name: string): Text => ({ kind: "name", name });
const thing = (name: string): Thing => ({ kind: "name", name });
const urlOf = (of: Thing): Text => ({ kind: "field", of });

const sends = (path: Text): Statement => ({ kind: "send", path });
const setsText = (name: string, value: Text = PATH): Statement => ({
  kind: "write",
  name,
  value: { for: "text", value },
});
const setsThing = (name: string, value: Thing = OBJECT): Statement => ({
  kind: "write",
  name,
  value: { for: "thing", value },
});
const setsUrl = (of: string, url: Text = PATH): Statement => ({
  kind: "writeField",
  of,
  url,
});
const hasThing = (name: string, value: Thing = OBJECT): Statement => ({
  kind: "declare",
  name,
  value: { for: "thing", value },
});
const hasText = (name: string, value: Text = PATH): Statement => ({
  kind: "declare",
  name,
  value: { for: "text", value },
});
const when = (...body: Statement[]): Statement => ({
  kind: "branch",
  test: FLAG,
  body,
  otherwise: [],
});
const stores = (keeper: Keeper, ...body: Statement[]): Statement => ({
  kind: "store",
  keeper,
  body,
});
const givesText = (value: Text): Statement => ({
  kind: "return",
  value: { for: "text", value },
});
const givesThing = (value: Thing): Statement => ({
  kind: "return",
  value: { for: "thing", value },
});

const callTo = (to: string, ...args: (Text | { thing: Thing })[]): Call => ({
  to,
  args: args.map((one) =>
    "thing" in one
      ? { for: "thing", value: one.thing }
      : { for: "text", value: one },
  ),
  waits: true,
});
const calls = (
  to: string,
  ...args: (Text | { thing: Thing })[]
): Statement => ({
  kind: "call",
  call: callTo(to, ...args),
});

const func = (
  name: string,
  params: string,
  gives: Func["gives"],
  ...body: Statement[]
): Func => ({
  name,
  isAsync: false,
  params: params
    .split(" ")
    .filter((one) => one !== "")
    .map((one) => ({
      name: one,
      for: one.startsWith("opts") ? "thing" : "text",
      hasDefault: false,
    })),
  gives,
  body,
});

const SHARED_URL: Outer = {
  name: "url",
  for: "text",
  starts: { for: "text", value: PATH },
};
const CONF: Outer = {
  name: "conf",
  for: "thing",
  starts: { for: "thing", value: OBJECT },
};

const program = (
  outer: readonly Outer[],
  functions: readonly Func[],
  ...main: Statement[]
): Program => ({
  outer,
  functions,
  main: func("main", "", null, ...main),
  style: "module",
  isSplit: false,
  startsItself: true,
});

const inClass = (one: Program): Program => ({ ...one, style: "class" });

const LOCAL_FIELD = [hasThing("conf"), setsUrl("conf")] as const;

export const FOUND: Readonly<Record<string, Program>> = {
  "field of a local, then a read": program(
    [],
    [],
    ...LOCAL_FIELD,
    sends(urlOf(thing("conf"))),
  ),
  "field of a local in a branch": program(
    [],
    [],
    hasThing("conf"),
    when(setsUrl("conf")),
    sends(urlOf(thing("conf"))),
  ),
  "field through a second name": program(
    [],
    [],
    hasThing("conf"),
    hasThing("same", thing("conf")),
    setsUrl("same"),
    sends(urlOf(thing("conf"))),
  ),
  "field of a copy": program(
    [],
    [],
    hasThing("conf"),
    hasThing("copy", { kind: "copy", of: thing("conf") }),
    setsUrl("copy"),
    sends(urlOf(thing("conf"))),
    sends(urlOf(thing("copy"))),
  ),
  "field of a shared object, then a read": program(
    [CONF],
    [],
    setsUrl("conf"),
    sends(urlOf(thing("conf"))),
  ),
  "field of a shared object, read in a called function": program(
    [CONF],
    [func("load", "", null, sends(urlOf(thing("conf"))))],
    setsUrl("conf"),
    calls("load"),
  ),
  "field of a shared object, passed as a path": program(
    [CONF],
    [func("load", "path", null, sends(text("path")))],
    setsUrl("conf"),
    calls("load", urlOf(thing("conf"))),
  ),
  "field of a shared object that a function gives back": program(
    [CONF],
    [func("getConf", "", "thing", givesThing(thing("conf")))],
    setsUrl("conf"),
    sends(urlOf({ kind: "result", call: callTo("getConf") })),
  ),
  "field of a parameter": program(
    [],
    [func("load", "opts", null, setsUrl("opts"), sends(urlOf(thing("opts"))))],
    calls("load", { thing: OBJECT }),
  ),
  "field that a called function writes": program(
    [],
    [func("fill", "opts", null, setsUrl("opts"))],
    hasThing("conf"),
    calls("fill", { thing: thing("conf") }),
    sends(urlOf(thing("conf"))),
  ),
  "field of an object that a function made": program(
    [],
    [func("make", "", "thing", givesThing(OBJECT))],
    hasThing("conf", { kind: "result", call: callTo("make") }),
    setsUrl("conf"),
    sends(urlOf(thing("conf"))),
  ),
  "object handed to a library": program(
    [],
    [],
    hasThing("conf"),
    { kind: "handOver", name: "conf" },
    sends(urlOf(thing("conf"))),
  ),
  "object that a called function hands to a library": program(
    [],
    [func("handOn", "opts", null, { kind: "handOver", name: "opts" })],
    hasThing("conf"),
    calls("handOn", { thing: thing("conf") }),
    sends(urlOf(thing("conf"))),
  ),
  "shared object that a called function hands to a library": program(
    [CONF],
    [func("handOn", "opts", null, { kind: "handOver", name: "opts" })],
    calls("handOn", { thing: thing("conf") }),
    sends(urlOf(thing("conf"))),
  ),
  "shared name that gets another object": program(
    [CONF],
    [func("load", "", null, sends(urlOf(thing("conf"))))],
    setsThing("conf"),
    calls("load"),
  ),
  "shared name that gets an object from a function": program(
    [CONF],
    [
      func("make", "", "thing", givesThing(OBJECT)),
      func("load", "", null, sends(urlOf(thing("conf")))),
    ],
    setsThing("conf", { kind: "result", call: callTo("make") }),
    calls("load"),
  ),
  "shared name, then a call that writes it": program(
    [SHARED_URL],
    [func("refresh", "", null, setsText("url"))],
    setsText("url"),
    calls("refresh"),
    sends(text("url")),
  ),
  "class field, then a call that writes it": inClass(
    program(
      [SHARED_URL],
      [func("refresh", "", null, setsText("url"))],
      setsText("url"),
      calls("refresh"),
      sends(text("url")),
    ),
  ),
  "class field in a branch": inClass(
    program([SHARED_URL], [], when(setsText("url"), sends(text("url")))),
  ),
  "class field in a stored function": inClass(
    program([SHARED_URL], [], stores("timer", setsText("url")), {
      kind: "store",
      keeper: "timer",
      body: [sends(text("url"))],
    }),
  ),
  "shared name kept in a local before it changes": program(
    [SHARED_URL],
    [],
    hasText("old", text("url")),
    setsText("url"),
    sends(text("old")),
  ),
  "shared name given back before it changes": program(
    [SHARED_URL],
    [
      func(
        "swap",
        "",
        "text",
        hasText("old", text("url")),
        setsText("url"),
        givesText(text("old")),
      ),
    ],
    sends({ kind: "result", call: callTo("swap") }),
  ),
  "parameter that changes after a function was stored": program(
    [],
    [
      func(
        "load",
        "path",
        null,
        stores("timer", sends(text("path"))),
        setsText("path"),
      ),
    ],
    calls("load", PATH),
  ),
  "local that changes after a function was stored": program(
    [],
    [],
    hasText("path"),
    stores("timer", sends(text("path"))),
    setsText("path"),
  ),
};
