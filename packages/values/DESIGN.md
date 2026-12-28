# How an adapter describes its language to the evaluator

This document covers writing a lowering for `@suss/values`, writing rows, and the limits the engine keeps to. The [README](./README.md) says what the package is for.

## Writing a lowering

A `Lowering<N>` is generic over the adapter's node type. The engine
never inspects a node. It only asks the lowering about it.

```ts
interface Lowering<N> {
  expression(node: N): Expression<N>;
  statement(node: N): Statement<N>;
  siteOf(node: N): Site<N> | null;
  functionOf(node: N): FunctionShape<N> | null;
  writtenTo(node: N): N | null;
  writesBehind?(read: N): WritesBehind<N> | null;
  ownerOf?(read: N): N | null;
  callable(node: N): N | null;
  mutatedInNestedFunction(root: N, name: string): boolean;
  freeNamesOf(fn: N): readonly string[];
  holeNameOf(node: N): string;
  declaredValueOf?(node: N): Value | null;
  followsWrites?(root: N, name: string): boolean;
  failsAt?(stmt: N): Failing | null;
  catches?(thrown: N | null, classes: readonly N[]): Catching;
  escapingNames?(stmt: N): readonly string[];
  leavesArgumentsAlone?(call: N): boolean;
  fieldsSpreadMaySet?(spread: N): ReadonlySet<string> | null;
  keyKindOf?(key: N, value: Value): KeyKind | undefined;
  readonly raisesOnMissingKey?: boolean;
  mayBeEnvironment?(node: N): (() => boolean) | null;
  readonly truthiness: Truthiness;
  readonly constantText: ConstantText;
  readonly rows: readonly Row[];
}
```

`truthiness` is the language's rule for what counts as true in a
condition. The engine settles an `if` or a `?:` with it, and the rows
for `!`, `&&` and `||` take it, so the engine never decides truth itself.
Languages disagree here: an empty dict is false in Python, `0` and `""`
are true in Ruby. A lowering writes its rule as a `TruthTable`, one
entry for each kind of value, and `truthinessFrom` turns it into the
rule.

`constantText` is what the language writes for a constant inside a
string. A missing value is `None` in Python, empty in Ruby and `null` in
JavaScript, and `1.0` keeps its point in the first two. The engine writes
a template with this table. The rows that build a string take a table
too, because a language can write the same value in two ways:
JavaScript's `join` leaves `null` out. A null entry says the language
refuses the value there, and the string gets a hole. `STRINGS_ONLY` has
null everywhere, for `+` in Python and Ruby.

A format spec writes a value in another way, as `f"{page:02d}"` does in
Python and `{:?}` in Rust. Such a part of a template has a `written`
function. It takes the value and returns the string, or null when suss
can't write it, which leaves a hole with the expression's name. Each
language has a table of what a letter in a spec writes, and `writtenIn`
adds the zeros of `02d`. `percentPieces` reads the `%` placeholders of
Python, Ruby and Go, and `filled` puts the arguments in.

`keyKindOf` says what a record's key is, since `1` and `"1"` are two keys
in Python, and `:id` and `"id"` are two in Ruby. A record has one entry
for each text, and the entry keeps the kind of its key. A read with
another kind of key doesn't find it. When a record has both keys, a read
of either gives a hole. JavaScript takes `1` for `"1"`, so TypeScript's
lowering leaves this out. The rows that write one key, such as
`storingKeyRows`, still go by its text.

Reading a key that isn't in the record gives `undefined` in JavaScript
and `nil` in Ruby. Python raises a `KeyError`, so its lowering sets
`raisesOnMissingKey` and the read gives a hole.

`siteOf` returns the root and the path of statements from the root's
body down to the one that contains the node. When the node's parent is
the root, the path includes the node itself, so a function placed in a
module body has a path of its own. `functionOf` returns a function's
parameters and its body. Each parameter comes with the expression it
defaults to, or null. For a module, `functionOf` returns its body as a
function with no parameters. Anything the lowering cannot express is
`opaque`, and the engine gives it a hole named by `holeNameOf`.

The engine calls `writtenTo` and `callable` only when it needs them, so
an adapter can back them with its resolution facts and pay nothing for
nodes nobody asks about.

A name can be written more than once, and the engine doesn't decide
which of those writes a read may get its value from. The rules already
work that out, and `writesBehind` passes it on. The engine knows what
each write gave in this run, which one ran last, and which ones are in
an arm that a condition ruled out. When the run has been through every
write the lowering lists, it uses its own value. For any other read it
asks `writtenTo`.

```python
path = "/a"
for path in rows:
    send(path)
```

The engine doesn't give a loop's variable a value. `writesBehind` lists
that write for the `path` in `send(path)`, and the run hasn't been
through it, so the engine doesn't take `"/a"` for the answer. No list of
the writes it can't do is needed. A parameter is the first write of its
name when a call passes something for it. A parameter that no call has
filled is a write the run hasn't been through.

A list or an object the run made keeps what was added to it since. One
that `writtenTo` leads to may have changed on the way to the read, so
its contents aren't known.

`ownerOf` says which function a name belongs to, so a read inside a
nested function gets the value from there and not from the nearest
function with a name spelled the same. A lowering can also give a name a
`variable` when an inner block declares its own, as `const` does in
TypeScript. A callback in that block reads the block's variable too, so
the lowering gives its read the same one.

Go's lowering doesn't have `writesBehind` yet. Without it the engine
uses the value it has, whichever write that came from.

When `writtenTo` finds nothing for a name or a member read, the engine
calls `declaredValueOf` before it falls back to a hole. A parameter
typed `"INSERT" | "UPDATE" | "DELETE"` has no value in the source, but
its type declares it is one of three. The lowering returns that set, and
`` `record.${op.toLowerCase()}` `` folds to three literals. TypeScript
reads the type off the checker, which follows a type alias or an enum
into another file. Python reads a `Literal[...]` annotation on a
parameter, through an alias the facts can follow. Ruby has no declared
types and leaves the method out. The engine never calls it for a call.
A call that comes back as a hole releases the arrays passed to it, and
a narrow return type tells the engine nothing about what the call did
to them.

In `const { TENANT = "sales" } = process.env`, `writtenTo` gives
`"sales"`, because nothing in the source writes the variable. The engine
then asks `defaultBehind` which object the pattern takes apart. When it
can't read that object's `TENANT`, it marks the value as a default taken
over an unread one, the way it marks `process.env.TENANT ?? "sales"`.

`leavesArgumentsAlone` keeps that from happening for a call that only
reads what it is given. A request library's call is one, and the
request pack says which calls they are, so a second request in the same
function still reads the options the first was given. TypeScript also
counts `Object.freeze`.

`mayBeEnvironment` says that a hole may be an environment variable. The
deployment may set one to `reports/daily`, so a reader of a request's
path wants to know which holes are one, and `environmentPartsOf` tells
it. TypeScript follows a name back to `process.env` for that, which takes
time, so the lowering returns a question. The engine keeps it with the
hole, apart from the value, and only `environmentPartsOf` asks it.
`encodeURIComponent` escapes a slash, so its row takes the question off.

## Writing rows

A row describes what one operator or library call does to abstract
values. Rows are the only place where knowledge about libraries lives.

```ts
{ kind: "operator", operator: "+", arity: 2, apply: ([a, b]) => plus(a, b, STRINGS_ONLY) }
{ kind: "method", method: "push", on: "sequence",
  apply: ({ receiver, args }) => ({ result: constant(0), receiver: appended(receiver, args) }) }
{ kind: "callee", origin: { module: "path", name: "join" },
  apply: ({ args }) => ({ result: joinedPath(args) }) }
```

A method row matches on the method name and the receiver's kind. A
callee row matches on the import origin the lowering resolves, so a
local function spelled like a library function does not match. A row
that changes its receiver in place returns the new content as
`receiver`. A row that returns the receiver itself returns `"receiver"`,
so a chain keeps its identity. The receiver arrives as its content, but
an array or record argument arrives as a `ref`, so `push` keeps the
identity of what it stores. A row that copies instead, as `concat` does,
calls `contentOf(arg)` to read the content behind the ref.

`filter` and `map` call the function they are given. A row for one asks
`returnedBy(position, values)`, which runs the function written as that
argument and gives what it returns, or null when it can't be run.

A callee row with `constructs: true` matches only a `new` call. When it
returns a record, the engine stores that record as a new object, so a
field the code writes on it afterwards, `error.status = 410`, is there
when the object is read again.

`operations.ts` has the building blocks a row usually needs: `plus`,
`appended`, `extended`, `joined`, `equals`, `startsWith`, `negated`,
`fallback`, `isPresent` and `recased`. `recased` changes the case of
every literal in a set. `startsWith` reads only as much of a
concatenation's settled head as it needs, so it can still return an
answer for a value whose tail is unresolved.

Rows that change a record in place say which fields they write.
`spreadInPlaceRows` is for Python's `dict.update` and Ruby's `merge!`,
`settingWhenMissingRows` for `setdefault`, `storingKeyRows` for `store`,
`removingKeyRows` for `pop` and `delete`, and `changedInPlaceRows` for a
change suss doesn't follow field by field, such as `clear`, which
unsettles every field. A key or an
argument the row can't read unsettles every field, as a spread suss
couldn't read does.

## Reading one field of an object

A request library sends its default method only when the options leave
`method` out. A reader of the method has to tell three cases apart: the
field is set, the field is left out, or the field may be something suss
didn't read. `fieldReadingOf` in `fieldReading.ts` gives that answer as
the `FieldReading` type from `@suss/ir-core`, and every adapter reads a
request's method through it.

A record suss read in full lists every field it has. A record that took
in something suss couldn't read is open: a spread it couldn't follow, a
key it couldn't read, or a write it couldn't place. An open record may
have any field, so a field it doesn't list is unread rather than left
out. When `fieldsSpreadMaySet` gives the fields a spread's declared type
allows, the record is open only to those, and any other field is still
left out.

A field written before something unread that may replace it keeps its
value, with a mark that `mayBeReplaced` reads. The method reader uses
the value and lowers its confidence. The mark is kept apart from the
value, as the mark for an unread default is, so comparing two values
ignores it. A join keeps it when either side has it. A join of two
records whose fields differ drops the list of fields the record is open
to, which leaves it open to any field.

## Reading a text under a secret's name

A summary must not say what `API_TOKEN` is, and the text alone doesn't
say that it's a token. So the engine marks each text it reads under such
a name: a variable, a field, a key, or the function that returned it. An
item of a list called `API_TOKENS` is marked too. `secretsIn` gives the
marked texts that are in a value.

The mark is kept apart from the value like the two above, and evaluation
goes on with the whole text. It moves on to what's computed from the
value, such as a template or a trimmed text, as long as the secret is
still in there. A row doesn't have to do anything for that. A reader that
writes a literal into a summary passes the texts on with `withSecrets`
from `@suss/behavioral-ir`, which hides them later.

## Spelling a route path

`pathOf` in `routePath.ts` turns a string value into the path a
boundary serves. Every adapter reads a route through it, so a provider
and a consumer in different languages pair. A hole is written `{name}`,
followed by `?`, `+` or `*` when it covers some other number of
segments. A piece that is one of a few texts is written `(v1|v2)`. An
absolute URL loses its origin, and a query string or fragment ends the
path where it starts.

## Sound evaluation

A plain evaluator gives the value a reader of the source wants. It reads
`process.env.X ?? "/v1"` as `/v1`, reads a name at the place its
function is written, and reads a parameter through the one caller that
passes it. That is right for a route path and wrong for a claim that a
condition can never be true, since some run may take the other value.

`new Evaluator(lowering, { sound: true })` gives a hole wherever its
value would not cover every run. A sound run:

- reads only names bound in the function it runs and the functions it
  inlines, and only names `followsWrites` is true of. A name may be
  written again, as long as every write is an assignment statement the
  run reaches in order. A name from outside, a parameter the call didn't
  pass, a member and a declared type are holes.
- makes every call when it reaches it, and inlines only what `callable`
  returns. A sound lowering returns a function there only when the call
  runs that function and nothing else.
- widens an object passed to code it cannot see, and every object inside
  it, and keeps it widened. A member read widens what it reads out, since
  that value is out of the engine's sight from then on. So does binding
  an object to a name the run doesn't read.
- widens, around each statement, what is behind the names
  `escapingNames` gives for it. The engine doesn't evaluate every part of
  a statement, such as what a `for` goes over, and doesn't follow every
  way one object can come to be in another. So a language where an empty
  list is false says which uses of a name can change or hand on what is
  behind it, and the rest are safe. Where every object counts as true,
  the lowering leaves it out.
- treats a statement the lowering leaves opaque as one that may have
  returned anything and changed any object, and widens every name and
  object a loop changed.
- joins two objects nothing else refers to into one, and widens two that
  something else refers to, since a write through that other name would
  not reach the join.
- keeps what a branch arm that returned left in the objects it returns.
- gives a hole for a run that used up its statement budget.

Each adapter has a sound lowering beside its plain one, with its own
rows: the logic operators, and nothing whose result kind depends on a
hole, such as `+`.

## Running a try

A handler starts from every place in the steps that may fail: a throw it
may take, or a statement with a call in it. Nothing says which calls
fail, so the values of the steps and of each handler all stay. A read of
a field counts when the steps have no call. The lowering says which
statements may fail with `failsAt`, and with `catches` whether a handler
for a class takes an error. A throw that no handler takes gives the
function no value.

The cleanup runs from every place the steps and the handlers were left,
with the values the names have there. A return, a throw or a jump in it
replaces what they returned. When the cleanup only does so on some
paths, both values stay.

## Taking one arm of a branch

Where two arms of an `if`, a `switch` or a `?:` meet, the engine joins
what each left, so `id ? "/x/" + id : "/x"` reads as no path. A caller
that wants each arm's value asks `forksIn` which branches the run left
open, then evaluates again with `arms`, the arm to take for each one.
The request reader in `@suss/recognize` does this to make one request
per arm.

```ts
forkTest?(fork: N, root: N): ForkTest | null;  // on the Lowering
evaluator.forksIn([node], { arms });            // the forks met, under the arms taken
evaluator.evaluate(node, { arms });             // the value, those forks taking those arms
```

`forkTest` says what a fork tests. Two forks with the same key take the
same arm, so the lowering gives a condition's text as its key only when
two forks with that text test the same value: the condition calls
nothing, and every name it reads is written at most once in the root.
Any other fork, and every `switch`, gets a key of its own. A `switch`
whose clauses fall into each other returns null and stays joined. One
leading negation is folded, so `if (!id)` is the key `id` with its arms
swapped. Arm 0 is the arm the condition being true takes, as the
lowering writes the arms.

Only the function the evaluated node is written in takes arms. An
inlined call, an outer read and a loop's first pass join as they always
do. The run reports a fork at the top of the function, or right inside
an arm it took, and only when its arms left the state different. When
the path to the node goes into an arm, or a guard's other arms return,
that key is fixed for the rest of the run, and a later fork whose
condition reads a name that test read is joined and not reported. A run
says when an arm it took returned before the node, and when it used up
its statement budget. Neither kind of run reads or writes the statement
memo of that function.

## Reading for one construction

`evaluate` takes a `site`, the construction that made the instance a
method runs on. The lowering gets it in `writtenTo`, which can then
follow a field to what that construction passed. Asking with a site
costs the rules a lot, and it costs as much when there's nothing to
find. Most of what a method reads has nothing to find: a client's method
works out a proxy from the environment, and no construction says
anything about that.

So the engine runs the method once with those questions left out. A
caller reads the method without a site first, and the engine remembers
which reads the lowering found nothing for then. Each of those becomes a
hole that keeps its question, and every other read is asked with the
site. Then the engine asks about the holes left in the value. If the
lowering finds nothing for them under the site either, the engine
returns the value. If it finds something for one, the engine runs again
and asks everything.

The engine doesn't ask without a site to find out what it may leave out.
In a run that takes most files from a cache, nobody may have asked that
question yet, and it would cost as much as the one it saves.

```ts
const proxy = process.env.PROXY;         // left out, and the URL doesn't use it
if (proxy) { config.agent = proxy; }
return get(`${this.base}/items/${id}`);  // the hole for this.base is asked about
```

A hole keeps its question through a name, a parameter and a template
string. Where two branches left the same hole, it has the questions of
both. Anything else made out of a hole has none: a choice between two
values, a default taken over the hole, or what a row returned. The
engine can't tell what those depend on, so it runs again. A row must
follow the same rule. Given a hole, it returns a hole or a value that
is right whatever the hole turns out to be.

A run given `arms` asks everything, since the caller picked them for the
forks a full run leaves open.

## Every time a place runs

`evaluate` reads a loop's variable as anything the loop may give it. An
app that loads each file of a folder needs the opposite, one answer for
each time through the loop:

```ts
for (const file of fs.readdirSync(routes)) {
  if (!file.endsWith(".js")) continue;
  app.use(`/${path.parse(file).name}`, require(path.join(routes, file)));
}
```

`TimesRun` in `timesRun.ts` lists those times. Each one says what the
loop's variable is in every place that reads it, and `evaluate` takes
that as `given`. So the prefix and the file are read together, and
`/orders` never ends up in front of the routes of `users.js`.

It asks the language six questions, which `ScopesOf` declares: which loop
or function is around a place, what gives its names a value, which
conditions come before the place, which names a declaration sets, where
each is read, and what a node's key is. Loops inside each other, a
function called from two places and one that calls itself for each folder
below then work the same in every language.

A time is left out when one of its conditions is false. It stays when suss
can't read the condition. A list suss can't read gives one time with an
unread element. After `if (a) { if (b) return; }`, the language says that
`a` and `b` may not both hold, which is `notAll`.

`@suss/recognize` asks the same about a route that only some callers of a
function get. It passes one call for each function, the one on the way to
that route, and leaves the route out when no time is left.

A run with `given` values remembers nothing, since its answers are for one
time through the loop. That matters for a function the loop calls:

```ts
function pathOf(file) {
  return path.join(routes, file);
}
for (const file of fs.readdirSync(routes)) app.use(require(pathOf(file)));
app.listen(3000);
```

To say what `routes` is in `pathOf`, the engine would run the code around
`pathOf`, and the loop there calls `pathOf` again. So a function that a
run comes into through a call reads the names around it from the caller's
state, where they are as the program has them at that moment. A function
from another file has no such state, and the engine runs that file.

With `givenForOneRun`, the caller says that the values are what one call or
one time through a loop gives. When they all belong to functions, the code
around those functions doesn't depend on them, so the engine reads the names
there in a plain run, which is remembered. Otherwise a helper that a long
file calls a hundred times would have the file run again for each call. A
caller that marks constructions leaves it out, since a construction is worth
the same to all of the code.

A function may lead back to itself, by calling itself or through others:

```ts
function walk(folder) {
  for (const entry of fs.readdirSync(folder)) visit(folder, entry);
}
function visit(folder, entry) {
  if (isFolder(entry)) walk(path.join(folder, entry));
}
```

The times of `walk` then depend on the times of `walk`. `TimesRun` goes
over the scopes with none for it first, then again with the times that
came out, until no function gets a call it didn't have. Code where nothing
leads back takes one pass.

That ends for a tree of folders, which is only so deep. It never ends for
`mount(prefix + "/again")` inside `mount`. After 100 passes, the functions
that still get new calls count as ones that nothing calls. They run once,
with their names unread, and what the functions around them pass on stays
known. The same happens once one question has read 10,000 values, which
calls that double every pass reach first.

Loops inside each other that run more than 20,000 times come out as one
time with nothing known. So does a place that more than 200 functions and
loops lead to, one through the other.

## Bounds

- `INLINE_DEPTH_CAP` limits how deep calls inline. Past it, a call is a
  hole.
- `STATEMENT_BUDGET` limits how many statements one `evaluate` runs.
  Past it, the run stops with the state it has. A caller can lower it
  through `EvaluatorOptions`.
- `SET_CAP` and `CONSTANT_CAP` limit how wide a set of literals grows.
  `SET_CAP` is 16, so an enum of ordinary size survives as a set. For a
  declared type wider than that, a lowering gives a hole, so the hole
  keeps the name of what it stood for.
- `literalsOf` takes a cap from its caller, because two sets side by
  side multiply. Past the cap it returns null, and the caller reads the
  value as one pattern with holes instead of a list of literals.

## Testing

`testLowering.ts` is a small language whose nodes are plain objects with
their lowered shape written in. `module()` fills in the parent links.
The engine tests are written against it, so a change to the engine can
be checked without any adapter. `leftUnasked.test.ts` makes up programs
in it and compares a run that leaves questions out with one that asks
them all.
