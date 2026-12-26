import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";

import { listingOf } from "@suss/resolution/body";

import { isExpressionKind } from "./expressions.js";
import { bodiesIn } from "./index.js";
import { isStatementKind } from "./statements.js";

interface Program {
  readonly source: string;
  readonly listing: string;
}

/** Each program with its body as `listingOf` prints it. A line that starts with `~` is one nobody wrote. */
const PROGRAMS: Readonly<Record<string, Program>> = {
  "a try with a call that may be skipped": {
    source: `
export async function reserve(req, res) {
  let status = 200;
  try {
    const user = (await find(req.params.id)) ?? notFound();
    if (user.active && (await allowed(user))) {
      status = 201;
    }
  } catch (error) {
    if (!(error instanceof OutOfStock)) throw error;
    status = 409;
  } finally {
    await close();
  }
  return res.status(status).end();
}
`,
    listing: `
  write reserve = function
    function (req by position 0, res by position 1) async
      ~ declare status
        write status = 200
        try
        ~ write t1 = wait find(req.params.id)
        ~ if t1 is nothing
          ~ write t1 = notFound()
        ~ declare user
          write user = t1
        ~ write t2 = user.active
        ~ if t2 is true
          ~ write t2 = wait allowed(user)
          if t2 is true
            write status = 201
        handler for every error
        ~ declare error
          write error = caught
          if not error is a OutOfStock
            throw error
          write status = 409
        cleanup
          run wait close()
        return res.status(status).end()
`,
  },

  "a loop with a callback and two ways out": {
    source: `
export async function sendAll(ids, done) {
  let sent = 0;
  for (const id of ids) {
    const order = await load(id);
    if (!order) continue;
    order.items.forEach((item) => { if (item.ready) sent += 1; });
    if (sent > 100) break;
  }
  done?.(sent);
}
`,
    listing: `
  write sendAll = function
    function (ids by position 0, done by position 1) async
      ~ declare sent
        write sent = 0
      ~ block A
          loop over ids
          ~ block B
            ~ declare id
              write id = item
            ~ declare order
              write order = wait load(id)
              if not order is true
                leave B
              run order.items.forEach(function)
                function (item by position 0)
                    if item.ready is true
                      write sent = (sent + 1)
                  ~ return undefined
              if sent > 100
                leave A
      ~ if not done is nothing
          run done(sent)
      ~ return undefined
`,
  },

  "parameters with patterns and defaults": {
    source: `
export function publish(body, { queue = "orders", ...rest } = {}) {
  return sqs.sendMessage({ QueueUrl: queue, MessageBody: body, ...rest });
}
`,
    listing: `
  write publish = function
    function (body by position 0, t1 by position 1)
      ~ if t1 is left out
        ~ write t1 = {}
      ~ declare queue
        write queue = t1.queue
      ~ if queue equals undefined
        ~ write queue = "orders"
      ~ declare rest
        write rest = t1 without queue
        return sqs.sendMessage({QueueUrl: queue, MessageBody: body, ...rest})
`,
  },

  "classes with fields, decorators and a constructor nobody wrote": {
    source: `
@Controller("orders")
export class Orders extends Base<Row> {
  static made = 0;
  static { var x = 1; Orders.made = x; }
  private rows: Row[] = [];
  readonly name = this.label();
  declare hidden: string;
  constructor(private readonly db: Db, @Inject("log") log?: Log) {
    log?.start();
    super(db);
    log.info(this.rows);
  }
  @Get(":id")
  async find(@Param("id", { type: () => String }) id: string) { return this.db.find(id); }
  get size() { return this.rows.length; }
  set size(value) { this.rows.length = value; }
  static make() { return new Orders(db); }
  [Symbol.iterator]() { return this.rows[Symbol.iterator](); }
}
class Plain extends Orders { more = 1; }
class Empty {}
`,
    listing: `
~ declare Orders
  write Orders = @Controller("orders")(class(Base))
    class
        write constructor = function
          function (db by position 0, log by position 1)
            ~ if not log is nothing
                run log.start()
              run super(db)
            ~ write this.db = db
              write this.rows = []
              write this.name = this.label()
              run log.info(this.rows)
            ~ return undefined
        write find = @Get(":id")(function)
          function (id by position 0) async
              return this.db.find(id)
        write size = function for a read
          function ()
              return this.rows.length
        write size = function for a write
          function (value by position 0)
              write this.rows.length = value
            ~ return undefined
        write this.make = function
          function ()
              return new Orders(db)
      ~ write t1 = Symbol.iterator
        write this.prototype[t1] = function
          function ()
              return this.rows[Symbol.iterator]()
        write this.made = 0
      ~ declare x
        write x = 1
        write Orders.made = x
~ declare Plain
  write Plain = class(Orders)
    class
      ~ write constructor = function
          function (t1 by otherPositions)
            ~ run super(*t1)
              write this.more = 1
            ~ return undefined
~ declare Empty
  write Empty = class()
    class
`,
  },

  "every kind of assignment": {
    source: `
let a, b = 1;
[a, b] = [b, a];
({ a, x: { y: b = 2 }, [key()]: a, ...rest } = row);
row.total += tax();
rows[next()] ??= "none";
const c = (count += 1) + count++;
const d = (queue ||= "orders");
rows[i++] = i++;
a = b = 3;
delete row.gone;
`,
    listing: `
  declare a
~ declare b
  write b = 1
~ write t1 = [b, a]
  write a = t1[0]
  write b = t1[1]
~ write t2 = row
  write a = t2.a
~ write t3 = t2.x
  write b = t3.y
~ if b equals undefined
  ~ write b = 2
~ write t4 = key()
  write a = t2[t4]
  write rest = t2 without a, x, [t4]
~ write t5 = row
  write t5.total = (t5.total + tax())
~ write t6 = next()
~ if rows[t6] is nothing
    write rows[t6] = "none"
~ write t7 = (count + 1)
  write count = t7
~ write t8 = count
  write count = (t8 + 1)
~ declare c
  write c = (t7 + t8)
~ write t9 = queue
~ if not t9 is true
  ~ write t9 = "orders"
    write queue = t9
~ declare d
  write d = t9
~ write t10 = i
  write i = (t10 + 1)
~ write t11 = i
  write i = (t11 + 1)
  write rows[t10] = t11
  write b = 3
  write a = 3
  unset row.gone
`,
  },

  "chains and the other expressions with a branch in them": {
    source: `
const n = order?.customer?.name;
if (row?.active && row.items?.length > 1) go();
row.save?.(id())?.then(x);
const v = a ? b() : c;
const w = f(a && b(), c);
`,
    listing: `
~ if not order is nothing
  ~ if not order.customer is nothing
    ~ write t1 = order.customer.name
    otherwise
    ~ write t1 = undefined
  otherwise
  ~ write t1 = undefined
~ declare n
  write n = t1
~ write t3 = ((not row is nothing and row.active is true))
~ if t3 is true
  ~ if not row.items is nothing
    ~ write t2 = row.items.length
    otherwise
    ~ write t2 = undefined
  ~ write t3 = (t2 > 1)
  if t3 is true
    run go()
~ if not row.save is nothing
  ~ write t4 = row.save(id())
  ~ if not t4 is nothing
      run t4.then(x)
  if a is true
  ~ write t5 = b()
  otherwise
  ~ write t5 = c
~ declare v
  write v = t5
~ write t6 = a
~ if t6 is true
  ~ write t6 = b()
~ declare w
  write w = f(t6, c)
`,
  },

  "a switch, and loops with labels": {
    source: `
function f(kind) {
  switch (kind) {
    case "a":
      return 1;
    case "b":
      go();
    case C:
      stop();
      break;
    default:
      if (x) break;
      other();
  }
}
outer: for (let i = 0; i < 10; i++) {
  while (true) { if (a) continue outer; if (b()) break outer; break; }
  do { x(); } while (await y());
}
label: { if (a) break label; b(); }
`,
    listing: `
  write f = function
    function (kind by position 0)
      ~ write t1 = kind
      ~ block A
          switch
            when t1 equals "a"
              return 1
            when t1 equals "b"
              run go()
              and on into the next arm
            when t1 equals C
              run stop()
            whatever is left
              if x is true
                leave A
              run other()
      ~ return undefined
~ declare i
  write i = 0
~ block B
    loop while i < 10
    ~ block C
      ~ block D
          loop
            if a is true
              leave C
            if b() is true
              leave B
            leave D
        loop while wait y() is true, asked last
          run x()
    after each round
      write i = (i + 1)
~ block E
    if a is true
      leave E
    run b()
`,
  },

  "imports, exports, an enum and a namespace": {
    source: `
import "./side";
import fs, { readFile as read, type Stats } from "fs";
import * as path from "path";
import old = require("old");
export { x } from "./x";
export default function () { return 1; }
enum Status { Open, Paid = "paid", Later = 5, Last }
namespace N { var z = 1; export const y = z; }
export const g = function go() { return go; };
export const h = async () => { await import("./lazy"); };
`,
    listing: `
  run import ./side
  write fs = import default of fs
  write read = import readFile of fs
  write path = import path
  write default = function
    function ()
        return 1
  write old = import old
  run import ./x
  write Status = {Open: 0, Paid: "paid", Later: 5, Last: 6}
~ declare z
  write z = 1
~ declare y
  write y = z
  write N = unknown()
~ declare go
~ write go = function
    function ()
        return go
~ declare g
  write g = go
~ declare h
  write h = function
    function () async
        run wait import("./lazy")
      ~ return undefined
`,
  },

  "elements and templates": {
    source: `
const e = <Row id={row.id} open {...more}>text {total} <b>x</b></Row>;
const f = <><Item.Part /></>;
const t = tag\`a \${b} c\`;
const s = \`x \${y} z\`;
`,
    listing: `
~ declare e
  write e = element Row({id: row.id, open: true, ...more, children: ["text ", total, " ", element "b"({children: "x"})]})
~ declare f
  write f = [element Item.Part({})]
~ declare t
  write t = template tag(["a ", " c"], b)
~ declare s
  write s = \`x {y} z\`
`,
  },

  "a generator, and what else a for can go over": {
    source: `
function* rows() { const got = yield 1; yield* others(); }
for (const key in row) print(key);
for await (const chunk of stream) print(chunk);
for (var j of list) print(j);
for (row.at of list) {}
function args() { return arguments[0]; }
void go();
const u = typeof q === "undefined" || q == null || "x" in q;
const neg = -1, big = 10n, re = /a/g;
`,
    listing: `
~ declare j
  write rows = function
    function () whenAskedForAValue
        give out 1, into t1
      ~ declare got
        write got = t1
        give out each of others()
      ~ return undefined
  write args = function
    function ()
        return arguments[0]
  loop over row
  ~ declare key
    write key = key of the item
    run print(key)
  loop over stream
  ~ declare chunk
    write chunk = wait item
    run print(chunk)
  loop over list
    write j = item
    run print(j)
  loop over list
    write row.at = item
  run go()
~ write t2 = (q equals undefined)
~ if not t2 is true
  ~ write t2 = (q is nothing)
~ write t1 = t2
~ if not t1 is true
  ~ write t1 = (q has key "x")
~ declare u
  write u = t1
~ declare neg
  write neg = -1
~ declare big
  write big = unknown()
~ declare re
  write re = /a/g
`,
  },

  "operators whose value nothing uses": {
    source: `
(prepare(), start());
ready && start();
ready || stop();
ready ?? stop();
ready ? start() : stop();
!start();
-start();
count++;
start() + stop();
void start();
delete rows.first;
`,
    listing: `
  run prepare()
  run start()
  if ready is true
    run start()
  if not ready is true
    run stop()
  if ready is nothing
    run stop()
  if ready is true
    run start()
  otherwise
    run stop()
  run start()
  run start()
  write count = (count + 1)
  run (start() + stop())
  run start()
  unset rows.first
`,
  },

  "operators whose value is used": {
    source: `
const kind = typeof start();
const nothing = void start();
const gone = delete rows.first;
const last = (prepare(), start());
const next = ++count;
const isOff = !on;
const here = import.meta.url;
const either = isOff === false ? on : last;
const Row = class { id = 1; };
const first = rows?.[index()].first;
const name = rows.at(0)?.name.trim();
`,
    listing: `
~ declare kind
  write kind = typeof(start())
  run start()
~ declare nothing
  write nothing = undefined
  unset rows.first
~ declare gone
  write gone = true
  run prepare()
~ declare last
  write last = start()
~ write t1 = (count + 1)
  write count = t1
~ declare next
  write next = t1
~ declare isOff
  write isOff = (not on is true)
~ declare here
  write here = import.meta.url
  if isOff equals false
  ~ write t2 = on
  otherwise
  ~ write t2 = last
~ declare either
  write either = t2
~ declare Row
  write Row = class()
    class
      ~ write constructor = function
          function ()
              write this.id = 1
            ~ return undefined
~ if not rows is nothing
  ~ write t3 = rows[index()].first
  otherwise
  ~ write t3 = undefined
~ declare first
  write first = t3
~ write t5 = rows.at(0)
~ if not t5 is nothing
  ~ write t4 = t5.name.trim()
  otherwise
  ~ write t4 = undefined
~ declare name
  write name = t4
`,
  },

  "values taken apart into members": {
    source: `
[box.first, [box.second = 1] = []] = rows;
({ [key()]: box.third = 2, ...box.rest } = row);
[, last, ...others] = rows;
for (start(); more(); ) { step(); }
for ({ id } of rows) { print(id); }
`,
    listing: `
~ write t1 = rows
  write box.first = t1[0]
~ write t2 = t1[1]
~ if t2 equals undefined
  ~ write t2 = []
~ write t3 = t2[0]
~ if t3 equals undefined
  ~ write t3 = 1
  write box.second = t3
~ write t4 = row
~ write t5 = key()
~ write t6 = t4[t5]
~ if t6 equals undefined
  ~ write t6 = 2
  write box.third = t6
  write box.rest = t4 without [t5]
~ write t7 = rows
  write last = t7[1]
  write others = t7 without 2 and 0
  run start()
  loop while more() is true
    run step()
  loop over rows
  ~ write t8 = item
    write id = t8.id
    run print(id)
`,
  },

  "a namespace, and a class with every kind of member": {
    source: `
namespace Shop {
  export const open = true;
  export function order() { return open; }
  export class Cart {}
  export enum Size { Small }
}
import Basket = Shop.Cart;
declare function later(): void;
abstract class Store {
  abstract read(): string;
  get size() { return 1; }
  set size(value) { keep(value); }
  static { register(this); }
  [key()]() { return 2; }
}
export default Store;
`,
    listing: `
  write order = function
    function ()
        return open
~ declare open
  write open = true
~ declare Cart
  write Cart = class()
    class
  write Size = {Small: 0}
  write Shop = unknown()
  write Basket = Shop.Cart
~ declare Store
  write Store = class()
    class
        write size = function for a read
          function ()
              return 1
        write size = function for a write
          function (value by position 0)
              run keep(value)
            ~ return undefined
      ~ write t1 = key()
        write this.prototype[t1] = function
          function ()
              return 2
        run register(this)
  write default = Store
`,
  },

  "a with, where a name may be a member of the object": {
    source: `
with (box) {
  print(name);
}
debugger;
export = box;
`,
    listing: `
  run box
  unknown
    run print(name)
  write export= = box
`,
  },
};

const bodyOf = (source: string) => {
  const file = ts.createSourceFile(
    "mod.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  return bodiesIn("mod.tsx", file).file.body;
};

const written = (listing: string): string => listing.replace(/^\n|\n$/g, "");

describe("the body of a TypeScript file", () => {
  it.each(Object.entries(PROGRAMS))("has %s", (_, { source, listing }) => {
    expect(listingOf(bodyOf(source))).toBe(written(listing));
  });

  it("is made again after its steps were dropped", () => {
    const { source, listing } = PROGRAMS["every kind of assignment"] as Program;
    const body = bodyOf(source);
    const { steps } = body;
    body.drop();
    expect(body.steps).not.toBe(steps);
    expect(listingOf(body)).toBe(written(listing));
  });
});

const kindsWhere = (
  matches: (kind: ts.SyntaxKind) => boolean,
): readonly ts.SyntaxKind[] =>
  Object.values(ts.SyntaxKind).filter(
    (kind): kind is ts.SyntaxKind => typeof kind === "number" && matches(kind),
  );

/** A node of a kind with only what the compiler looks at to tell what the kind is. */
const nodeOf = (kind: ts.SyntaxKind) =>
  ({ kind, expression: { kind: ts.SyntaxKind.Identifier } }) as unknown;

describe("the kinds of syntax", () => {
  // The compiler makes these itself, and no source has one.
  const neverWritten = new Set([
    ts.SyntaxKind.NotEmittedStatement,
    ts.SyntaxKind.MissingDeclaration,
    ts.SyntaxKind.PartiallyEmittedExpression,
    ts.SyntaxKind.CommaListExpression,
  ]);
  // A program runs nothing for these.
  const onlyDeclares = new Set([
    ts.SyntaxKind.InterfaceDeclaration,
    ts.SyntaxKind.TypeAliasDeclaration,
    ts.SyntaxKind.NamespaceExportDeclaration,
  ]);
  // These are parts of a list, a class or a call, and are read there.
  const partOfAnother = new Set([
    ts.SyntaxKind.PrivateIdentifier,
    ts.SyntaxKind.SpreadElement,
    ts.SyntaxKind.OmittedExpression,
    ts.SyntaxKind.ImportKeyword,
  ]);

  it("have an entry for every statement", () => {
    const missing = kindsWhere(
      (kind) =>
        ts.isStatement(nodeOf(kind) as ts.Node) &&
        !neverWritten.has(kind) &&
        !onlyDeclares.has(kind) &&
        !isStatementKind(kind),
    );
    expect(missing.map((kind) => ts.SyntaxKind[kind])).toEqual([]);
  });

  it("have an entry for every expression", () => {
    const missing = kindsWhere(
      (kind) =>
        ts.isExpression(nodeOf(kind) as ts.Node) &&
        !neverWritten.has(kind) &&
        !partOfAnother.has(kind) &&
        !isExpressionKind(kind),
    );
    expect(missing.map((kind) => ts.SyntaxKind[kind])).toEqual([]);
  });
});
