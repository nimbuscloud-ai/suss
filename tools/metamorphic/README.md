# @suss/metamorphic

This package rewrites a program in ways the language treats as
equivalent, and checks that suss still describes the same boundary
access.

## Why

Every other oracle in this repo lets a missing result pass. The fuzzer
checks that extraction survives and that the output validates. The
dogfood invariant checks that a declared export produces a summary. A
call suss failed to follow gives a well formed summary with one fewer
effect, and passes all of those checks.

Writing more tests does not fix that, because whoever writes a test
already has a particular way of writing the code in mind. Every storage
pack test constructs its client inline, since that is the smallest
program that reproduces the behavior. suss itself is written with
factory functions and few classes, so running suss over its own source
never exercises the code patterns its users write.

So instead of adding cases, this package takes one program whose
effects are known and rewrites it. Moving a call into a helper does not
change what the program does. If the summary changes, suss has a
resolution gap, and the failing rewrite shows which one.

## How it runs

A seed is the smallest program with a known answer: one discovered
unit, one recognized boundary call, one effect. A seed does not write
the program out. It declares what the call needs, and a rewrite decides
where the client is created and where the call goes.

Each rewrite builds a whole program from the seed. The suite extracts
it and compares two things with the seed's own extraction:

- **The boundary accesses the run describes**, wherever it attributes
  them. A rewrite that moves the call into a helper moves the effect
  onto that helper's own summary, and it is still the same access.
- **What the discovered unit reaches.** The suite walks the calls the
  run recorded from the unit, and collects the boundary accesses on
  every function it reaches. This shows that the unit is connected to
  the access, and that the run did not only mention it somewhere.

Line numbers, unit names and file paths change under rewriting, so the
comparison ignores them, along with the call's source text, its group
id and its origin.

## Adding a seed

Add one to `SEEDS` in `src/seed.ts`. A seed supplies the type
declarations its client library ships, an import line, the type a
client is annotated with, an expression that creates one, and the call
itself as a function of a client expression and an id expression. Every
rewrite then runs against it with nothing else to write.

Pick a pack whose effect is easy to state, which in practice means the
call writes its container as a literal. Two seeds take about a second,
and each one after that adds about half a second.

## The object in front of the call

A pack follows an object that a library makes or passes in: an Express
app, a request, a Prisma client, a queue. The rewrites in
`src/indirection` put something between that object and its use.

```ts
app.get("/items", items);

// the same app, "a parameter in another file"
register(app); // register.ts: other.get("/items", items)
```

There is a small program for every pack, and each one is rewritten in
every way `forms.ts` lists. A rewrite is written once. It takes how the
object is made and the one thing the program does with it, and it
doesn't know whether it moves a router or a Redis client. `language.ts`
writes the result as TypeScript, as JavaScript with `require`, as
Python or as Ruby.

A rewritten program has to give the same answer as the direct one: the
same route with the same statuses, conditions and middleware, or the
same call, reached from the same function.

| A rewrite is | When the run on it |
|---|---|
| same | says the same as the run on the direct program |
| wrong | states something that isn't so, such as another route or another table |
| missing | leaves something out, and nothing in it says so |
| noted | leaves something out, and says there is something it couldn't read |

One rewrite has two callers. They pass a client for one address and a
client for another, or two responses that get different statuses,
through the same function. It's right only when each caller gets back
what it passed. A run that gives one caller the other's address is
wrong, also when each address is right for one of them.

`knownGaps.json` lists every rewrite that isn't the same. A new one
fails the suite, and so does one in the file that is fixed. The numbers
in `knownGaps.test.ts` say how long each list is, so a change that makes
a list longer shows up in review.

```sh
npm run -w @suss/metamorphic indirection express redis  # two packs
npm run -w @suss/metamorphic indirection                # every pack
npm run -w @suss/metamorphic indirection:write          # take out what is fixed
```

`npm test` runs one in twelve of the rewrites, always the same ones.
The nightly Fuzz workflow runs all of them, with `ALL_REWRITES=1`.

### Adding a seed

A pack without a program fails `seeds.test.ts`.

- For a pack that reads a call, add a `callSeed` in
  `src/indirection/seeds`. It takes how the object is made, its type,
  and the call as a function of an expression for the object.
- For a pack that finds routes or components, write every object of the
  program out as `Parts`. `hono.ts` is a short one to start from. The
  rewrites move each object in `objects`, one at a time, and leave the
  definitions in `fixed` alone.
- For a pack that doesn't follow any object, add the reason to
  `withoutSeed.ts`.

If the object itself has an address, such as a base URL, a table or a
queue, give the seed a `second` one with another address and another
call. For a route, `withSecondRoute` adds a second one with its own
status. Without them, the seed has no rewrite with two callers.

The library's type declarations go in `library`, so nothing has to be
installed. Add the seed to its group in `seeds.ts`, and then write its
gaps to the file:

```sh
npm run -w @suss/metamorphic indirection:write kysely
```

`indirection:write` refuses a gap of any seed it isn't given, because
that is something suss read before. Read the new entries before you
commit them. A program that wouldn't run gives a gap that isn't suss's.
An object that can only be used once, or only while a request runs,
can't be moved to the top of a file, for example.

### Adding a rewrite

1. Add its title to `FORMS` in `forms.ts`. It becomes a row of the table.
2. Write it in `MADE_FORMS`, for an object the program makes, and in
   `GIVEN_FORMS`, for one a function gets with every call. Each says what
   goes in the object's place: an expression, and the statements or the
   files it needs. Give null where the program would fail or nobody would
   write it.
3. If the languages spell it differently, add a piece to `Language` and
   write it in all four.
4. For another way to export a function, add its title to `EXPORT_FORMS`
   and write it in `exportForms`, in each language that has it. A pack
   that finds a function by its export gets it without a change to its
   seed.
5. Ruby methods aren't values, so a Rails action or a resolver in
   graphql-ruby has its forms written by hand in `rubyMethods.ts` and
   `rails.ts`. A rewrite that isn't there is left out for them.
6. Write its gaps with `indirection:write "the title"`, and change the
   numbers in `knownGaps.test.ts`.

### What the table doesn't have yet

- **Languages:** Go and Rust have no writer in `language.ts`. JavaScript
  with `require` is there for Express, Fastify, Hono, Next.js, Lambda,
  axios, pg, Node, Apollo Server and the exports of a package.
- **Packs:** `withoutSeed.ts` has ten, each with the reason. The gRPC
  and Connect packs need a seed with their first pattern.
- **Values a pack declares:** a program has one use of each object. No
  rewrite moves an error handler, a request's body or headers, a
  transaction that a store passes to a callback, or the command that an
  AWS client sends.
- **Ways of passing a value:** nothing goes through an array or a map, a
  base class, a default parameter, a variable that is assigned twice, or
  two of the rewrites one after the other.
- **Two callers:** only the factory has them, and only for Express,
  Fastify, Hono, axios, openapi-fetch, hey-api, httpx, Faraday, Mongoose,
  Active Record, BullMQ, Celery, Sidekiq and Active Job. Two callers that
  pass different texts have a table of their own, below.
- **Python conditions:** suss keeps them as source text, so a rewrite
  can't show that suss lost track of the request in one.
- **Programs suss doesn't read directly:** `missingDirectly` in
  `knownGaps.json` says what is left out of each, and the rewrites of
  that part aren't judged.

## Two callers, and a value each

A helper often gets a table's name or a status from the code that calls
it. The 245 programs in `src/callers` each have two callers that give
one helper a different value:

```ts
function pull(key: string) {
  return pool.query(`SELECT id FROM ${key}`);
}

export function first() {
  return pull("aaa");
}

export function second() {
  return pull("bbb");
}
```

The route of the first caller has to reach the table `aaa`, and the
second one's has to reach `bbb`. There are 11 ways to give the value,
such as an argument, a closure or a field a subclass sets again. There
are six things to use it for: a URL, a table, a queue, an environment
variable, a status and a route. Each is written in TypeScript, in
JavaScript with `require`, in Python and in Ruby.

| A program is | When suss gives |
|---|---|
| right | each caller its own value |
| wrong | a caller the other one's value, both values, or `zzz`, which some programs set first and then replace |
| missing | a caller nothing, or a loop over both values only one of them |
| noted | a caller the table, but not which one it is |

```sh
npm run -w @suss/metamorphic callers        # the tables
npm run -w @suss/metamorphic callers:write  # take out what is fixed
```

`src/callers/knownGaps.json` has the programs that aren't right, and it
works like the file for the rewrites. `callers:write` takes the title of
a row or a column that is new, such as `"ruby, a route"`.

To add a way to give the value, add its title to `WAYS` in `program.ts`
and write it in `javascript.ts`, `python.ts` and `ruby.ts`. To add a
thing, do the same with `THINGS`, and say in `verdicts.ts` where a
summary has its value.

Ruby has no program for a route, because Rails registers its routes in
one file, and only six for a status. A loop over two statuses is left
out everywhere, because a request gets one response.

## Callers through stored functions

`src/callers/stored` generates small programs in TypeScript, Python and
Ruby where a target function or method is reached through a field, list,
map, closure, bound function, cross-file holder, conditional receiver,
subclass/base union, map receiver entry, or imported helper alias. Three
programs also check when `what calls <target>` must include or omit an
incompleteness note (same-named method on an unread receiver, function
passed to unread package code, and a direct caller with nothing unread).
Each program also defines a decoy target and plain-value objects that
share common field names (`id`, `name`, `user`).

Each program is run with Node, Python or Ruby to record which callers
actually invoke each target and decoy. suss then extracts the source
files (leaving out any external package stubs used only at run time) and
answers `what calls <target>`. A run is right when it names every caller
that ran each target and none that did not, notes an unread call or
escape where one exists, and omits the note when every call was followed.

```sh
npm run -w @suss/metamorphic callers        # includes the stored-callers table
npm run -w @suss/metamorphic callers:write  # update src/callers/knownGaps.json
```

## Known gaps

`KNOWN_GAPS` in `src/rewrite.test.ts` lists the rewrites suss does not
follow yet, each with the reason and where it is written down. A gap
that starts passing also fails the suite, so a closed gap does not stay
on the list. `@suss/resolution` uses the same approach for the cases an
adapter's facts do not cover.
