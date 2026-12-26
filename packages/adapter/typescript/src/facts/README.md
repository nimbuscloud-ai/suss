# facts

Discovery has to find the function behind an export, and an export is
often not a function. It can be a call to a wrapper factory, an alias of
an alias, a name re-exported through a barrel, or a `.bind`. Two
functions follow those chains:

- `resolveCallable(value)` returns the function a value ends up being.
- `filesImportingTransitively(files, packages)` returns the subset of
  those files that reach any of those packages, following re-exports
  through project files.

## How it works

`extract.ts` walks one source file and writes down what it contains, as
flat tuples: which nodes are functions, what each variable is declared
as, what the file imports and exports, which call passes which argument.
Nothing is resolved at this step. A node's identity is its file path
plus its start and end offsets. A side table maps that identity back to
the ts-morph node, so each answer comes back as something the rest of
the adapter can use.

`store.ts` contains the rules and runs them on `@suss/datalog`. Rules
compose. A handler wrapped twice and then re-exported through a barrel
resolves even though nobody wrote a rule for that combination, and a
walker written per pattern would need its own case for it. So we write
rules.

## Wrapper transparency

`unwraps(f, k)` is the rule that catches the most cases in production
code. If `f` returns a function whose body calls `f`'s parameter `k`,
then calling `f` gives you back argument `k`. That covers factories
written in the project without anyone configuring anything. It also
covers a factory that hands its argument to another factory, and a call
made inside a closure nested in the returned function.

A library wrapper's body is not in the project, so the pack declares the
wrapper instead, by the module that exports it and the name it exports:

```ts
transparentWrappers: [
  { module: "@sentry/aws-serverless", name: "wrapHandler", argument: 0 },
]
```

The language's own library is in the same position. The store declares
`Object.assign` as handing back argument 0 on every run, keyed on the
global the extractor records for a callee only library declaration
files declare.

## What a decorator means

`unwraps` tells you what a factory hands back. The other question about
a wrapper is what it is. A class decorated with `@MetadataResolver()` is
a resolver, even though nothing about the class says `Resolver`.

`importedNamesOf(value, modules)` returns the library names behind a
value, and it follows both ways a value can refer to one. In the first,
the value is that name under whatever local spelling it has, as in
`import { Controller as Resource }`. In the second, calling the value
calls that name. A project decorator written as
`(path) => Controller(path)` works that way, and so does one written as
`applyDecorators(Controller(path))`. The pack then checks whether the
framework's own decorator is among the names that come back.

Getting several names back is normal. A wrapper that combines two
library decorators applies both of them, so a caller looks for the one
it cares about instead of expecting a single answer.

What the framework's decorator is given is a separate question, because a
wrapper can change it. `(path) => Controller(`api/${path}`)` applied as
`@Api("cats")` gives `Controller` the path `api/cats`. So discovery finds
the framework call inside the wrapper and reads its arguments with the
wrapper's parameters bound to what the class passed. When the wrapper
makes one of several calls, as `path ? Controller(path) : Controller()`
does, the evaluator says which one the class's arguments pick. If they
don't settle it, the route has no path.

The result of `importedNamesOf` is memoized against the declaration. One wrapper is applied
across hundreds of files, and the question is about the wrapper itself,
whichever use of it prompted the question.

`importedAsOf(value, modules)` asks only the first half: which export
the value is under a local spelling. When an import binds the value,
the store answers from the import and from what a project barrel
forwards, which is the question `importOriginsOf` asks, and does not
walk into the module's own exports. A pack that recognizes a call by
the export its callee was imported as asks this about every callee an
import binds, in every component of a frontend. Walking each one into
the library's declaration file cost a derivation of its own each time,
and on the largest React frontend that was most of the run.

## A module a generator wrote into the project

A pack's import gate asks whether a file reaches the pack's package.
`filesImportingTransitively` works that out by following the project's
own imports. A file that gets the library through a barrel, or through a
module that built the library's client and exported it, is selected the
same as one that imports the package directly.

A code generator breaks that, because there is no package to import.
Prisma's generator takes an `output` directory, and a project that
points it inside its own tree then writes `import { PrismaClient } from
"../generated/client"`. No specifier anywhere says `@prisma/client`, so
the gate rules every file out and the pack never runs.

`generatedModules.ts` handles that case. A pack declares
`generatedModules: { of, markers, dirs }`, where `of` is the package the
generated module is a copy of. `markers` lists the files its generator
leaves beside the module it wrote, and a relative import into a
directory containing one of those files counts as an import of `of`.
Prisma declares `schema.prisma`, which its generator copies into the
output directory both at the default location under
`node_modules/.prisma/client` and in a project's own tree. The check
costs one `existsSync` per directory a relative import points at,
memoised for the run, and it runs only for packs that declare a
generated module.

Before anyone runs the generator, the directory does not exist and has
no marker in it. So `dirs` reads the project's configuration for where
the generator writes, and an import into one of those directories
counts whether or not anything is there yet. The `imports` facts record
where an import that resolves to no file points, as an absolute path.

A bare specifier points into the project through the tsconfig's
`baseUrl` and `paths`, the way the compiler maps it. A NestJS app with
`"baseUrl": "./"` writes `import { PrismaClient } from
"src/generated/prisma/client"`, and that counts. For a bare specifier
only the configured directories count, and the marker does not. A
package such as `prisma/config` also maps under `baseUrl`, into the
project's own `prisma/` folder, and that folder contains a
`schema.prisma` too.

The same directories count past the gate. An import into one gets an
`imports` fact with `of` as its module, beside the keys any import gets,
so a question about `@prisma/client` finds a client imported from
`../generated/client` without the pack listing the directory. A file in
one counts as declared by `of`, so `methodDeclaredIn` accepts a method
the generated client declares the way it accepts one under
`node_modules/@prisma/client`. The store keeps the run's generated
modules for both, and `declaredByPackage` is the check on a declaration
file.

## Files that a loop loads from a folder

Many apps list a folder when they start and load whatever is in it:

```js
for (const file of fs.readdirSync(routes)) {
  require(path.join(routes, file))(app);
}
```

No import says which files those are. `folderLoads.ts` works out what the
argument of that `require` is each time through the loop, and states one
`imports` fact for every file. The rules then go on from there as they do
for a `require` that is written out, with no relation of their own for
it. A rule that needs one answer finds several, and says nothing.

`values/folderRows.ts` has what `fs.readdirSync`, `path.join`, `filter`
and the glob libraries do to a value, along with `import.meta.glob` and
`require.context`. `values/loopScopes.ts` says which loops and functions
are around a place, and `TimesRun` in `@suss/values` lists the times.
A mount in such a loop gets the prefix and the file of the same time from
`discovery/folderMounts.ts`.

Three things follow from reading the disk here:

- The files are part of the program, so they have to be known before the
  type checker starts. This reads one file's syntax and never asks the
  checker, so a folder that comes in from another file stays unread.
- A folder is a dependency like a file is. It's listed through
  `RunReads`, so a file added there or removed makes the next run read
  again what used the listing.
- The compiled app lists `orders.js` where the source has `orders.ts`. If
  a loop comes to no file under the names in the source, it's read again
  under the compiled ones.

A load stays unread when suss can't read it for one of the times. That
includes a function that calls itself with a longer path every time, since
those times never end. A file with no computed `require` or `import` in
its text costs one search of that text.

What it doesn't follow yet: a class that the loop loads and makes an
object of, `new Route().mount(app)`; `import.meta.glob` with its `import`
option; and a function that is passed `require.context`.

## Member reads are asked about late

What `orders.list` refers to is a question for the type checker, and
`binds` says the answer. Nothing else a file states costs as much, and
most of those reads are never on a chain that a question follows. In a
large JavaScript app the checker used to be asked about 77,000 of them,
and 76 of those got a `binds`.

So `extract.ts` leaves each read in the store's `MemberReferences`. The
store asks about one once a rule or a lookup looks for its `binds`. From
the other side, when something looks for what refers to a method or a
field, the store asks about every read of that name. The rest of the
read is stated right away: what it is read off, and under which name.

`Database.stateLate` runs this for the questions the rules ask, so a
question can't be asked in a way that skips it. A rule that would look
through every `binds` is refused when the program is built. That's also
the thing to watch for in a new rule: state how it gets to the name or
the declaration before it reads `binds`.

A search for a function's callers starts at the function, and the chain
to `orders.list` goes through the value of `list`. Asking about the read
would state that value, and nobody has asked yet. So `extractCallFacts`
states the values that only a member read refers to: the variables a
namespace exports, the fields of a class expression, and a script's
`var`. When you add another declaration that a member read can `bind`
to, make sure that its value is stated in its own file as well.

## Cost

A query extracts the file its value lives in, evaluates the rules, and
reads which files the rules are still waiting on. The rules under
`deriveOnDemand` record that as demand facts. The demands on
`moduleExport` and `moduleForwards` with the module column bound point
at files the query has not read yet. The store extracts those files,
evaluates again, and repeats until the rules ask for nothing new. Then
it reads the answer.

So the question decides which files it reads: the value's own file,
every module the chain from that value imports through, to any depth,
and the callers of any parameter the chain reaches, as the next section
says. A value that resolves without leaving its own file costs one file
of extraction. An import of a package resolves to
the package's declaration file, which is read like any other module.
That file's own imports are followed only where a name the chain
reaches is re-exported from them.

Because a query reads only what its question demands, its answer does
not depend on what was asked before it. The store keeps every file it
has extracted in one database, so an earlier query's facts are there
when a later one runs. The wave walk this replaced widened one import
hop at a time and stopped at the first hop that produced a candidate.
Its answer depended on which of two branches an earlier query happened
to have read. Now the demanded closure is read in full before the
answer is taken, so extra facts from earlier queries change nothing the
question reads.

`exportsOf` is the one answer whose order is visible, since discovery
walks the table and emits summaries as it goes. The rounds derive the
table in the order the files arrived. So once the closure is loaded, the
store derives the table once more in a database that has the export
statements of those modules and nothing else. The order then follows the
file's own statements, whatever was read before.

The rows a question derived stay for the next ones, and the resolution
DESIGN.md says for how long. So the demand relations also contain what
earlier questions waited for. The store follows the notes from its own
question to tell those apart, which keeps the files a question reads
the same.

`exportsOf` gives the same table for a CommonJS file as for an ES module,
so a reader that finds a unit by its export never asks which one a file
is. `exports.load = load` is an export called `load`. When a file sets
`module.exports`, the table has the members of that object under their
names and the object itself as `default`, because that's what
`import x from` and a framework that loads a file's default both get.
`module.exports = require("./lib")` has everything `lib` exports. A name
that two branches of an `if` set is left out, since either could be the
one that counts.

Which object a member is written on decides whether it's exported.
`exports` and `module.exports` start as one object, and `commonJs.ts`
follows each assignment that gives either of them another one, and each
variable that is set to one of them:

| The file | What it exports |
|---|---|
| `const h = module.exports; h.load = load;` | `load` |
| `const h = {}; h.load = load; module.exports = h;` | `load` |
| `const h = module.exports; module.exports = main; h.load = load;` | `main` alone |

A variable that is given two values may be either object, so an export
written through it is left out.

An import takes from a CommonJS file what `require` gives. So each name
on the object a file sets `module.exports` to has an `exportsAs` row, and
the object has one under `default`. `module.exports = require("./lib")`
and `{ ...require("./lib") }` are stated as `reExportsAll`. With those
rows, `import { load }` and `const { load } = await import("./lib.js")`
follow the rules an ES module's exports do, from the import to the
function and from the function to its callers. The file's own export table
leaves these rows out, since it finds the same names in the order they're
written. A package's file has none of them. Packs and types say what a
package gives, and following its `module.exports` would open the files
inside it.

A file can read its own exports too, as `router.get("/", exports.list)`
does. `exports` and `module.exports` are stated as an import of the file
itself, so the rules for `require("./lib").list` cover it. When the file
ends with `module.exports = router`, no other file can get `exports.list`,
and the read is bound to the value the file wrote there. `h.list` is bound
to its value the same way.

Several values can go into one question. `resolveWrittenValues`,
`resolveCallables`, `resolveCalledFunctions` and `importOriginsOfMany`
ask about every value at once, read the files any of them demands,
derive once, and then read each answer. Most of what a question costs
is the engine's rounds, which take about the same time for one value as
for a few hundred. So a caller that has a file's
receivers or a body's arguments in hand asks about them together. The
answer for each value is then read over every file the question read,
which can be more files than that value alone would have led to. The
single-value methods ask the same question with one value in it.

Nearly every file in the project gets asked the gate question, so suss
works it out for all of them at once. `moduleGraph.ts` resolves each
module specifier once, keeps the edge, and derives `reachesPackage` over
those edges with the same engine everything else here runs on. Asking
file by file used to walk the same subtree once for every file that
reached it. On a NestJS monorepo of 6,400 files that came to three
million specifier resolutions for 35,000 distinct edges.

## Reading a caller's file

A query follows the imports of the file it starts in, which is where a
value's definition is. What a caller passed runs the other direction:
the call is in a file that imports this one, or in the same file. When
the chain reaches a parameter, the rules ask which calls run its
function, and that question shows up as a demand on `callsFunction`
with the function bound. The store reads it the way it reads a demand
on `moduleExport`. It states every call in the function's own file and
in each file that reaches that file through its imports, then evaluates
again.

Every call in those files goes in, not only what their exports refer
to. A file's own extraction states its exports and the statements at
its top level. A call inside a function nothing exports, or under an
`if` at the top of the file, is otherwise stated only when some other
question walks into it, and then what a parameter comes to would depend
on which questions the run asked first: one more pack in the run could
change another pack's summaries. Each file's calls are stated once per
run, however many parameters lead to it.

`ResolutionStore.extractFiles` reads a set of files before any question
is asked, so their facts are already in the store. Route discovery uses
it for the file set the active packs apply to. That is how an app built
in one file and registered on in another gets joined up. A run whose
packs register nothing reads nothing extra.

`argumentsPassedTo(parameter)` needs this most. It returns every call of
the function the parameter belongs to, with the argument that call wrote
at it, exactly as the caller wrote it and before any settling. Settling
it through `comesTo` would stop at a function or an object, so a
parameter given a GraphQL document would get no answer at all. The
caller reads the argument itself, since it knows what kind of value it
is looking for. With this, one project hook in front of `useQuery`
turns into one operation per component.

`callsPassing(parameter)` asks the reverse, and it uses facts already in
the store, with no need to read the caller's file first. It returns
every call in the parameter's own function, or in a closure inside it,
that hands the parameter to something else. Take a helper that reads an
environment variable through a parameter its own caller only forwards,
`wrap(name) { return read(name); }`. You find it by asking what `wrap`'s
parameter is passed to, then asking the same of `read`'s.

`environmentReadsFilledIn(call)` gives a reader standing at a call the
environment reads whose variable's name the call decides. The store
reads the files that write the environment object and finds the reads
whose key depends on a parameter. The shared walk in `@suss/recognize`
then goes from call to call, and `callersOf` first reads every file that
reaches the file of a function it asks about, since a caller has to
import it. The result is worked out once per run and does not depend on
which call asked first. The reader asks at every call to a project
function. Reading the callee's file at each of those calls would read
thousands of files on a large service to find one helper.

`isEnvironmentValue(value)` asks whether a value is the environment
object. A reader holding the argument of a schema parse uses it. A
parameter is the environment when some caller hands it the object. The
same run works out which parameters those are by going forward from the
files that write the environment. Each call that hands the object on
has its callee read, one hop a round, until no new call turns up.
Asking from the parameter instead would read every file that reaches
the parameter's own file. For a service most of the project imports,
that is most of the project.

A local that starts as the environment and is written again, as in
`let data = process.env; if (file) { data = { ...data, ...more }; }`,
has a value of its own at each read. A read in a spread or a condition
has no facts until a question reaches it, and this question is asked
once. So the store states every read of such a local before it asks, in
the files that write the environment and in those whose parameters are
given it.

The REST client wrappers use the same question. A generated HTTP client
builds its request out of a parameter, so the path and the verb at the
library call are holes. The store returns the calls that filled that
parameter, and the evaluator runs again with the parameter bound to what
each caller wrote. The round repeats outward while a hole is left. A
client nobody calls directly comes out as one request per service
method.

`returnsCall(func, call)` is the other half of that reading. It asks
whether running the function hands that call back, so a wrapper that
forwards the library's result can be told apart from one that returns
something of its own. It is `isWrittenAs` asked of what the function
returns. A result written into a name first gives the same answer, and a
result handed to a function the rules cannot follow does not.

`copiesReturned(func, call)` asks about a function that returns a copy
of the result instead, `{ ...result, data }`. It returns the properties
each copy writes in place, `data` here, so the adapter can check them
against what its pack says a copy may replace. The spread's own facts are stated during the
question, since a spread's key comes with none (see below).

The callers are in files that import the parameter's own file, so those
get read first. `ModuleGraph.filesReachingFile` returns the files in a
candidate set that reach a given file, directly or through a barrel. It
walks up from the file through the import edges package reachability
already resolved, and keeps nothing of the walk. A run asks about
thousands of files, and a row for every file reaching each of them
would stay in memory to the end of the run. The candidates are the
files `notePossibleCallers` was given,
and the adapter fills that with the files its packs apply to. Without
it, the store falls back to every file the project has loaded outside
`node_modules`.

On the caller's side, the facts come from the call itself: `call` and
`callArg`. Extraction otherwise follows a file's exports, and
`registerRoutes(app)` is written as a statement, so those calls are
recorded separately. Only calls spelled `name(args)` are recorded. A
method call is left out, because method calls are most of the calls in a
body, and writing down every argument of every one of them slows a run
measurably.

## How a value reaches the place it is used

Discovery asks the fact layer what a value at a given position is,
instead of reading whatever syntax happens to be there.
`router.get("/users", listUsers)` is how an Express codebase usually
writes it, and the syntax at the argument is an identifier.

Generation turned up eleven ways a handler can reach its registration.
These resolve:

| How it reaches | Example |
| --- | --- |
| written there | `router.get("/p", (req, res) => {})` |
| a name | `router.get("/p", handler)` |
| a property read | `router.get("/p", routes.list)` |
| an array index | `router.get("/p", routes[0])` |
| an alias | `const alias = handler` |
| an import | `import { handler } from "./unit.js"` |
| a barrel | one re-export in between |
| two barrels | two |

An index resolves because an array stores its elements under their
positions. An object literal emits the same fact, so the property rule
covers both without knowing anything about arrays.

Three do not:

- **A call's return.** `const pick = () => handler; router.get("/p",
  pick())`. A rule saying a call comes to what the callee returns would
  give a wrapper factory a second answer alongside the one `unwraps`
  gives, and two answers resolve to nothing. Telling the two apart needs
  the rule to ask whether the callee unwraps. That is negation over a
  relation derived from the rule itself, and it does not stratify.
- **A factory's object argument.** `const built = build({ handle:
  handler })`, where `build` returns `options.handle`. This is the rule
  that was tried and taken out, described above.
- **A parameter, unless the caller's file has been read.** `const
  register = (handle) => router.get("/p", handle)`. Whoever calls
  `register` supplies the function. That call is in a file that imports
  this one, and a query following imports never reaches it. A caller
  that already knows the file set can read it first; see "Reading a
  caller's file" above.

## Where a local goes

The question above runs from a use back to a value. Mount and route
discovery also ask the other way: whether a local a function builds,
`const testApp = express()`, leaves that function. Lazy extraction
states facts only for expressions some question reached, so
`localUses.ts` walks the declaring function for every reference to
the local and states what the expression around it does with the
value. A call, an object or array literal, a return and a parameter
default are emitted the way any question would emit them. A method
called on the value is followed to wherever its result goes. A write
through a property or a class field initializer is an unplaced
`storesProperty`. A write under a key, a spread and a JSX prop or
child are `holdsUnderKey`, another name taking it is `mayHold`,
`yield` is `yieldsValue`, and a branch of `c ? a : b` or of `c && a`
is `conditionalBranch`. No value step goes through those rows, except a
`mayHold` row once the name's own facts list every write, and those
facts state the same row. So asking the question changes no other
answer. A ternary that any
question reaches states its two branches the same way, so a call
through `c ? T[k] : undefined` can find the table it reads.

The store then asks `wantedUses` about each reference, since each
TypeScript reference has a key of its own, and keeps the answer per
declaration. A spelling left out of that walk looks like no use at
all, and the mount or route is dropped when it may serve, so a new
spelling needs a case there and a test in `droppedApp.test.ts`.

## What it over-approximates

`unwraps` asks whether the returned function calls a parameter. It does
not ask whether the wrapper behaves like that parameter. So a guard
factory, `requireRole(check)`, resolves to the predicate instead of to
the route it guards, and `instrument(onDone)` resolves to the callback.

Most of that looseness comes from the nested-closure hop. Most of the
recall comes from it too: dropping it on a production serverless
monorepo took summaries from 304 to 139, so it stays.

When two arguments both qualify, suss treats it as a failure and does
not guess. `resolveCallable` returns null when the rules reach two
different functions, since picking one would make the answer depend on
the order the facts arrived in.

Nothing here models conditional exports. Discovery filters what comes
back, and the precision is recovered there.

## Why a spread or a template hole has a key and no facts yet

`writtenEntryAt` says which collection a spread unpacks, and `holeAt`
says which value a template literal puts in a hole. Python and Ruby
state facts for every expression, so a reader following either key
finds them. Here the key comes with no facts behind it, and the store
states them when a question reaches the node.

Stating them while the object or the template is written down would ask
the checker about nodes no question reached. The checker numbers each
type in the order it makes it, and a union prints in that order. So one
extra question in one file can change the order in which
`Omit<Props, "a">` prints its members in another file's summary, though
neither file changed.

## Why a written value has to be an expression

`resolveWrittenValue` returns the expression a value was written as,
and it returns null when there are two of them. One chain produces two
candidates that are one value:

```ts
const command = new GetObjectCommand({ Bucket: "uploads", Key: key });
```

`command` is written as the construction. The rules also read a
construction as arriving at an instance, so the chain runs one more step
to the class `GetObjectCommand`. A class is an object value, which is a
stopping point for this question too. Both candidates describe the same
value: one is the expression that made it, the other is the class it is
an instance of.

The second candidate exists only once the file declaring the class has
been extracted, and facts stay in the store after the query that pulled
them in. So the same question gave different results when asked on its
own and when asked after an unrelated query. It returned the
construction the first time and null the second, with nothing about the
code changed in between. Requiring the answer to be an expression drops
the class, because a class declaration is not an expression, and the
question is what the source wrote the value as. A caller that wants the
class asks `resolveObject`.

A call is followed further than a name:

```ts
const build = () => axios.create({ baseURL: "https://billing.example.com" });
const made = () => build();
const client = made();
```

`resolveWrittenValue` gives `made()` for the name `client`, because a
pack may recognize that call. Asked about the call `made()`, it gives
`axios.create(...)`, through as many functions as return one another's
calls. `writtenNodeOf` in discovery asks both questions, so it gives
the construction for `client` too. `resolveWrittenStep` stops at
`build()`, for the caller that lists which calls made a router, and
`resolveEvaluatedValue` starts from the same step, so that a call is
evaluated with its own arguments.

One answer can still depend on what was read before it: a parameter's
value. The argument step runs from a call to the parameter it fills, and
the call is in a file that imports this one, which no demand asks for.
So a parameter resolves to whatever the files read so far pass it. A
caller who knows the file set uses `extractFiles` to make that the same
every time; see "Reading a caller's file" above.

## When something does not resolve

Suspect the facts before the rules.

Every rule here describes one hop. A factory chain three deep, a closure
two levels down, a barrel re-exporting a wrapper: nobody wrote a rule
for any of those, and all of them work, because the engine composes
what it has. So when something comes back null, the usual cause is a
fact the extractor never wrote down. A missing rule is less likely.

A production service showed this. Against it, suss resolved 11 of the
handlers the deployment template declared and missed the rest. Those
went through a factory in another package that reached its argument
from inside a closure written as an arrow without braces, and the
extractor skipped the body of any arrow written that way. Fixing one
condition in extraction let the existing rules find every handler that
had a body to find.

The same reasoning applies in reverse. If smaller rules can build up a
pattern between them, try deleting the rule that spells that pattern
out. A pattern with its own rule is one the inference never had to get
right. The shorthand-arrow body used to be described twice, once in the
walk and once next to it, and the copy next to it is what hid the
closure above. Deleting it meant making the walk cover the one node it
could not see, which is less code to keep correct.

## What a name that is written again states

```ts
let url = base;
if (isTest) {
  url = mock;
}
fetch(url); // base or mock
url = other;
log(url); // other
```

Each read of a local written more than once binds to the value it has
there. `rewrittenNames.ts` works this out for every such local of a file,
the first time somebody asks about one of them. When one write reaches a
read, the read binds to that write's value. When several do, it binds to
the point where their paths meet. That point has a `mayHold` row for each
of them, and `writesAllStated` lets a rule step to every one.

It reads the bodies of the functions that declare the locals.
[`src/body/`](../body/README.md) makes them, and
[DESIGN.md](../../../../resolution/DESIGN.md#what-a-name-has-at-each-read)
in the resolution package describes the rest, which the languages share.

A write whose value the source computes, as `count += 1` does, gives
`writesUnstated` in place of a value. So do a loop variable, a `catch`
variable and a name a pattern binds, which start as something no
expression writes out. A `let` with no initializer is undefined until a
write runs, and that start isn't counted as a write. A reader that needs
to know asks `mayBeUnset`, which reads the body for that one variable and
says whether a path gets to the read before any write. After
`if (!row) return`, no path does.

Another module reads a name after this one has run, and after any of its
functions may have. `export { url }` leads to the declaration, so there's
a read there, once the last statement is done, for each such name the
module declares. `export default url` runs once and takes the
value `url` has at that moment, so it leads to the read in the statement.

A read that no path gets to, such as one after a `return`, binds to the
declaration too. For a name that belongs to a function the declaration
has the last write when the function runs them all in order, and
otherwise a `mayHold` row for each write `writesToBinding` lists.

A parameter starts as what its callers pass. Most functions that write a
parameter write `opts = opts || {}`, which fills in what a caller left
out, and a parameter written only that way stays what its callers pass.
`valuesReplacedAt` says which values a write replaces: `??` and `??=`
replace null and undefined, `||` and `||=` replace every falsy value,
and any other write replaces whatever was passed. Only that last kind
counts as a write.

Two readers can still say what such a parameter is. The evaluator asks
for it only where a run hasn't reached a write yet. `parameterReadBefore`
gives it what the caller passed there, when the run follows every write.
A response helper's status parameter is what the call site wrote out,
when that value is one the writes keep.

The subject of a condition is read where the condition is, so it can
come before any write. `let row = cache.get(id); if (row === undefined)
{ row = load(id); }` tests what the cache gave. `isReadBeforeWrites`
is true when the declaration, the read and every write are in one body,
the read runs first, and a loop doesn't run it again on the same local.
The source order is the run order except in two places: a pattern runs
after the value it takes apart, and a `switch` tests every `case` before
it runs its `default`. A nested function or a class can run at any time.
A read or a write inside one counts as after. In a loop that contains
both, the read runs again after the write unless the next statement is a
`return`, a `throw` or the loop's own `break`. A `try` inside the loop
counts as going round again, since it may catch what left.

A subject can only write a parameter as an input of the unit, so a
parameter of any other function stays unresolved once it's written. In
`fields.map((field) => ...)` the component's caller never passed
`field`. In `app.get("/orders", (req, res) => ...)` the callback is the
unit, and `req` is its input. What a `.then` passes its callback is
known, and it's read as a local is. A predicate that is read in place of
its call is the unit while its body is read, and then each of its
parameters is replaced by what the call passes.

Every reader that follows a declaration to its value asks
`isWrittenAgain` or `onlyValueOf` first. A pattern, the head of a
`for ... of`, a cast and a second `var` all write a name, and
`walk/nameWrites.ts` lists them in one place, so add a new kind of write
there.
