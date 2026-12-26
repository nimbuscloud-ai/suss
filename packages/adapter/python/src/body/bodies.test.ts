import { describe, expect, it } from "vitest";

import { listingOf } from "@suss/resolution/body";

import { parsePython } from "../parser.js";
import { bodiesIn } from "./index.js";

interface Program {
  readonly source: string;
  readonly listing: string;
}

/** Each program with its body as `listingOf` prints it. A line that starts with `~` is one nobody wrote. */
const PROGRAMS: Readonly<Record<string, Program>> = {
  "a function with default values and a try": {
    source: `
def reserve(order, *rows, db: Session = Depends(get_db), limit=10) -> Order:
    try:
        user = find(order.user_id) or missing()
        if user.active and allowed(user):
            status = 201
    except (KeyError, OSError) as error:
        raise Conflict("taken") from error
    except Exception:
        raise
    else:
        status = 202
    finally:
        close()
    return status
`,
    listing: `
~ write t1 = Depends(get_db)
  write reserve = function
    function (order by positionOrName 0, rows by otherPositions, db: Session by name, limit by name) -> Order
      ~ if db is left out
        ~ write db = t1
      ~ if limit is left out
        ~ write limit = 10
        try
        ~ write t1 = find(order.user_id)
        ~ if not t1 is true
          ~ write t1 = missing()
          write user = t1
        ~ write t2 = user.active
        ~ if t2 is true
          ~ write t2 = allowed(user)
          if t2 is true
            write status = 201
        handler for KeyError, OSError
          write error = caught
          throw Conflict("taken") because of error
        ~ unset error
        handler for Exception
          throw caught
        otherwise
          write status = 202
        cleanup
          run close()
        return status
`,
  },

  "loops with an else, a break and a continue": {
    source: `
async def send(ids):
    for id in ids:
        if id is None:
            continue
        order = await load(id)
        if sent > 100:
            break
        sent += 1
    else:
        log("all")
while (row := rows.next()) is not None:
    print(row)
`,
    listing: `
  write send = function
    function (ids by positionOrName 0) whenWaitedFor async
      ~ block A
          loop over ids
            write id = item
          ~ block B
              if id is nothing
                leave B
              write order = wait load(id)
              if sent > 100
                leave A
              write sent = (sent + 1), which changes the value
          run log("all")
      ~ return None
~ block C
    loop
    ~ write t1 = rows.next()
      write row = t1
    ~ if not t1 is nothing
      otherwise
      ~ leave C
      run print(row)
`,
  },

  "comprehensions and a generator": {
    source: `
ids = [row.id for row in rows if row.ok]
by = {row.id: row for group in groups for row in group}
total = sum(row.total for row in rows)
`,
    listing: `
~ write t1 = []
~ loop over rows
    declare row
    write row = item
    if row.ok is true
    ~ write next place of t1 = row.id
  write ids = t1
~ write t2 = {}
~ loop over groups
    declare group
    write group = item
  ~ loop over group
      declare row
      write row = item
    ~ write t3 = row.id
    ~ write t2[t3] = row
  write by = t2
  write total = sum(function(rows))
    function (t1 by position 0) whenAskedForAValue
      ~ loop over t1
          declare row
          write row = item
          give out row.total
      ~ return None
`,
  },

  "assignments to more than one target": {
    source: `
first, *rest, last = rows
a = b = make()
rows[at()].total += 1
del rows[0], a
`,
    listing: `
~ write t1 = rows
  write first = t1[0]
  write rest = t1 without 1 and 1
  write last = t1[-1]
~ write t2 = make()
  write a = t2
  write b = t2
~ write t3 = rows[at()]
  write t3.total = (t3.total + 1), which changes the value
  unset rows[0]
  unset a
`,
  },

  "every kind of pattern": {
    source: `
match command:
    case "go" | -1 | None:
        go()
    case Refund(amount=a) | Charge(amount=a) if a > 0:
        see(a)
    case [1, *others]:
        see(others)
    case first, second:
        see(first)
    case {"type": "paid", **more}:
        pay(more)
    case int(code) as whole:
        see(whole)
    case _ if ready:
        guarded()
    case other:
        see(other)
`,
    listing: `
~ write t1 = command
  switch
    when (t1 equals "go" or t1 equals -1 or t1 is nothing)
      run go()
    when (t1 is a Refund or t1 is a Charge)
    ~ if t1 is a Refund
        write a = t1.amount
      otherwise
      ~ if t1 is a Charge
          write a = t1.amount
      and a > 0
      run see(a)
    when (unknown(t1) is true and t1[0] equals 1)
      write others = t1 without 1 and 0
      run see(others)
    when unknown(t1) is true
      write first = t1[0]
      write second = t1[1]
      run see(first)
    when (unknown(t1) is true and t1 has key "type" and t1["type"] equals "paid")
      write more = t1 without ["type"]
      run pay(more)
    when t1 is a int
      write code = t1
      write whole = t1
      run see(whole)
    when true is true
      and ready is true
      run guarded()
    whatever is left
      write other = t1
      run see(other)
`,
  },

  "a with, which is a try that its object can end": {
    source: `
with open(path) as file, lock:
    read(file)
`,
    listing: `
~ write t1 = open(path)
~ write t2 = t1.__enter__()
~ try
    write file = t2
  ~ write t3 = lock
  ~ write t4 = t3.__enter__()
  ~ try
      run read(file)
    handler for what t3 decides
    cleanup
    ~ run t3.__exit__()
  handler for what t1 decides
  cleanup
  ~ run t1.__exit__()
`,
  },

  "several except* that one error can run, each around the one before it": {
    source: `
try:
    run()
except* KeyError:
    x = 1
except* ValueError as group:
    x = 2
else:
    x = 3
finally:
    done()
`,
    listing: `
  try
  ~ try
      run run()
    handler for KeyError
      write x = 1
    otherwise
      write x = 3
  handler for ValueError
    write group = caught
    write x = 2
  ~ unset group
  cleanup
    run done()
`,
  },

  "a class, whose names its own functions don't see": {
    source: `
class Order(Base, metaclass=Meta):
    total: int = 0
    name = name
    @app.get("/paid")
    def paid(self, at, /):
        return super().paid(at, name)
    async def run(self, name=name):
        async with self.open() as name:
            pass
`,
    listing: `
~ run Meta
  write Order = class(Base)
    class
      ~ declare total: int
        write total = 0
        write name = name
        write paid = @app.get("/paid")(function)
          function (self by position 0, at by position 1)
              return super.paid(at, name)
      ~ write t1 = name
        write run = function
          function (self by positionOrName 0, name by positionOrName 1) whenWaitedFor async
            ~ if name is left out
              ~ write name = t1
            ~ write t1 = self.open()
            ~ write t2 = wait t1.__aenter__()
            ~ try
                write name = t2
              handler for what t1 decides
              cleanup
              ~ run wait t1.__aexit__()
            ~ return None
`,
  },

  "a function that gives out values": {
    source: `
def values(n):
    got = yield n
    yield from other(n)
    def inner():
        nonlocal got
        got = 2
        return got
`,
    listing: `
  write values = function
    function (n by positionOrName 0) whenAskedForAValue
        give out n, into t1
        write got = t1
        give out each of other(n)
        write inner = function
          function ()
              write got = 2
              return got
      ~ return None
`,
  },

  "imports, and what suss has no steps for": {
    source: `
from app.models import Order as O
import os.path, json as j
from x import *
try:
    run()
except find() or ValueError:
    x = 1
exec "x = 1"
`,
    listing: `
  write O = import Order of app.models
  write os = import os
~ run import os.path
  write j = import json
~ run import x
  unknown
    run run()
  ~ write t2 = find()
  ~ if not t2 is true
    ~ write t2 = ValueError
    write x = 1
  unknown
`,
  },

  "values that run in parts": {
    source: `
a = "a" "b"
b = f"id-{id}{total:>{width}}"
c = [1_000, 0xff, -1, 1.5, 2j, ...]
d = rows[1:n], grid[x, y]
e = then if check() else other
f = lambda a, b=size(): a in (1, 2) or a not in b
g = isinstance(a, (int, str)) and not a == None
h = first < size() < last
assert paid, "not paid"
`,
    listing: `
  write a = "ab"
  write b = \`id-{id}{(total format width)}\`
  write c = [1000, 255, -1, 1.5, unknown(), Ellipsis]
  write d = tuple [rows[(1 slice n)], grid[tuple [x, y]]]
  if check() is true
  ~ write t1 = then
  otherwise
  ~ write t1 = other
  write e = t1
~ write t2 = size()
  write f = function
    function (a by positionOrName 0, b by positionOrName 1)
      ~ if b is left out
        ~ write b = t2
      ~ write t1 = (a is one of 1, 2)
      ~ if not t1 is true
        ~ write t1 = (not a is in b)
      ~ return t1
~ write t3 = isinstance(a, tuple [int, str])
~ if t3 is true
  ~ write t3 = (not a is nothing)
  write g = t3
~ write t4 = size()
  write h = ((first < t4 and t4 < last))
  run paid
`,
  },

  "sets, spreads and changes in place": {
    source: `
ids = {1, 2, *others}
names = {row.name for row in rows}
merged = {**first, "id": 1}
raw = b"x"
same = a is b
rows[key()] += 1
rows[0].total -= 1
if (ready):
    if isinstance(a, int):
        start()
`,
    listing: `
  write ids = set [1, 2, ...others]
~ write t1 = set []
~ loop over rows
    declare row
    write row = item
  ~ write next place of t1 = row.name
  write names = t1
  write merged = {...first, id: 1}
  write raw = unknown()
  write same = (a is b)
~ write t2 = rows
~ write t3 = key()
  write t2[t3] = (t2[t3] + 1), which changes the value
~ write t4 = rows[0]
  write t4.total = (t4.total - 1), which changes the value
  if ready is true
    if a is a int
      run start()
`,
  },

  "names for types": {
    source: `
type Rows[T] = list[T]
type Pair = dict[str, int | None]
type Known = shop.Order
def first[T](rows: list[T], *, last: bool = False) -> T:
    return rows[0]
`,
    listing: `
  write Rows = list[T]
  write Pair = dict[tuple [str, (int | None)]]
  write Known = shop.Order
  write first = function
    function (rows: list[T] by positionOrName 0, last: bool by name) -> T
      ~ if last is left out
        ~ write last = false
        return rows[0]
`,
  },

  "types on a field and on a second write, and a name that a comprehension writes":
    {
      source: `
type Count = int | list[int].Item
def last(row, rows: dict[str, int | None].Item):
    row.total: int = 0
    count = 0
    count: Count = 1
    ids = [found := one.id for one in rows]
    return found
`,
      listing: `
  write Count = (int | list[int].Item)
  write last = function
    function (row by positionOrName 0, rows: dict[tuple [str, (int | None)]].Item by positionOrName 1)
        write row.total = 0
        write count = 0
        write count = 1
      ~ write t1 = []
      ~ loop over rows
          declare one
          write one = item
        ~ write t2 = one.id
          write found = t2
        ~ write next place of t1 = t2
        write ids = t1
        return found
`,
    },

  "a print from Python 2, and a try that somebody is still writing": {
    source: `
print >>log, orders
try:
    save(orders)
except KeyError as error
    log(error)
`,
    listing: `
  unknown
    run log
    run orders
  unknown
    run save(orders)
    run KeyError
    write unknown()[tuple []] = caught
`,
  },

  "a match whose last case fits anything": {
    source: `
match order:
    case str(text):
        read(text)
    case Point(0, y=place):
        move(place)
    case Refund() | _:
        close(order)
`,
    listing: `
~ write t1 = order
  switch
    when t1 is a str
      write text = t1
      run read(text)
    when (t1 is a Point and unknown(t1) equals 0)
      write place = t1.y
      run move(place)
    whatever is left
      run close(order)
`,
  },
};

describe("the body of a Python file", () => {
  it.each(Object.entries(PROGRAMS))("has %s", async (_name, program) => {
    const { rootNode } = await parsePython(program.source);
    const { body } = bodiesIn("mod.py", rootNode).file;
    expect(`\n${listingOf(body)}\n`).toBe(program.listing);
  });
});
