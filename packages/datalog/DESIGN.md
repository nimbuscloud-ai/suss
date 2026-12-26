# How the Datalog engine evaluates

The [README](./README.md) says what `@suss/datalog` is for.

## Design constraints

1. **Pure TypeScript with no dependencies.** The CLI ships on npm, so
   it cannot require a native binary.
2. **Rules are data.** A rule is made of `Rule` / `Literal` / `Term`
   objects, built with `rule` / `lit` / `notLit` / `variable` /
   `constant`.
3. **Negation must be sound.** The engine checks that the rules
   stratify. Every variable in a negated literal must be bound by an
   earlier positive literal.
4. **A rule can compare two bound values.** `less`, `atMost` and
   `differs` make a literal the join works out instead of looking up.
   Both variables have to be bound by positive literals of the same
   body. New facts can't change what a comparison comes to, so it adds
   no strata, and a rule set that uses one can still resume and still be
   asked on demand.

## What it does to stay quick

The engine uses semi-naïve iteration. Each round costs in proportion to
the facts derived in the round before it, and the engine does not go
back over everything it already knows.

A round also runs only the rules that can use those facts. Each
stratum lists, per relation, the rules that read it in a positive
literal. A round runs the rules listed under the relations that gained
facts, in the order they were written, and skips the rest. A rule
with nothing new under any of its positive literals would not read a
row or derive anything. suss's resolution rules number in the hundreds,
and most rounds add facts to a few relations, so looking the rules up
costs less than checking each one. The join order and the rules that
fire are the ones a round over every rule gives, so the rows read and
the facts derived stay the same.

A join uses an index whenever it can. Once a literal has any term fixed,
either written as a constant or bound by an earlier literal, the join
looks the value up in a per-column index instead of walking the whole
relation. The engine builds a column's index the first time a join asks
for it and keeps it up to date after that. A relation that no join
reads by that column never gets an index.

When a literal has two or more terms fixed, the join still picks it by
the smallest one-column bucket, and then reads the rows that agree on
every fixed column from an index over that set of columns. Take
`reaches(x, z, instance) <- reaches(x, y, instance), stepsTo(y, z,
value)` in the round where `reaches(a, b, instance)` is new. The bucket
for `y = b` has every step out of `b`, of every kind. The index over
`y` and the kind has only the value steps. Those rows come in the order
the one-column bucket has them, so the join finds the same matches in
the same order and derives the same facts in the same order. It skips
only rows that would fail to unify.

The facts new in a round have no index, so a literal reading them
checks each one. A literal with a constant reads them sorted by that
column instead, and the sort happens once per round, relation and
column. suss's closure rules state each step's kind as a constant, and
a demand-rewritten program has twenty or more rules reading one demand
relation with a different kind each. Before the sort each of them read
every new demand fact. On an 8,400-file TypeScript server with the
packs `suss init` suggests, the sort and the index over several columns
took the rows read from 64.3 million to 39.3 million with
byte-identical summaries.

Each relation stores its facts in a trie keyed on the tuple's atoms. A
walk takes one map lookup per column until it reaches the first column
where no other tuple shares the atoms so far. The fact's key is stored
there, along with its tag, and the walk compares the rest of the tuple
with the key's own. Checking whether a tuple is already known stops at
the first column that misses and builds nothing along the way.

The trie used to keep a map at every column of every fact. Most facts
have an atom no other fact shares in their first or second column,
such as a node id, so most of those maps had one entry. On a
6,000-file TypeScript frontend with 6.1 million facts, storing the key
at the first column no other tuple shares took the live heap after the
reachable closure from 8.3 GB to 7.3 GB. The column indexes had the
same pattern: 5.2 million of their 6 million buckets had one tuple, each
in an array of its own. A bucket now keeps a lone tuple as it is, and a
lookup wraps it in an array when asked, which took the heap to 6.95 GB.

The join makes that check constantly. Every candidate a rule derives
goes to `add`, and on a large project almost all of them are facts the
database already has. The engine used to identify a tuple by joining
its atoms into a string. For the node ids suss uses, that string ran to
60 or 200 characters. Building and hashing it took 41.6 seconds of a 71
second run over a 719-file Python project, more than half the whole
run.

The trie is keyed on the atoms themselves. Interning each atom to an
integer would cost two map lookups per column, one to get the integer
and one to follow it, where the atom needs one. The atoms a rule binds
are the same string objects the caller asserted, so V8 hashes each of
them once and keeps the hash, and the second lookup gains nothing.
Measured both ways, interning was slower.

The join does not always read a rule body in the order it was written.
In each round, one literal reads from the facts that arrived in the
previous round. That list is usually short and has no index, so the
join reads it first, once, and every literal after it starts with some
variables already bound. Take `chain(x, z) :- chain(x, y), binds(y, z)`
in the round where new `binds` facts arrive. Written order asks for
`chain(x, y)` with nothing bound, which scans every chain fact and tries
each one against every new binding. Reading the new `binds` facts first
binds `y`, and the join then reads `chain` through its index on that
column. On suss's own sources that one reordering took the rule from
2.4 seconds to 55 milliseconds.

A round's new facts are not always the shorter list. A program the
demand rewrite produced has many rules that read one demand relation
and then a relation a pack states in a handful of rows, such as
`suppliesParameter(module, name)`. When a round adds more new facts
than that, reading each one costs more than reading the handful. So
when another positive literal shares a variable with the new facts and
has fewer rows than them, the join reads that literal first and looks
the new facts up under the shared variable. The lookup needs the new
facts indexed on that column. Building the index reads each of them
once, and the rule that builds it is charged for it, the same as the
sort by a constant. Every other rule in the round that starts the same
way shares the index. A rule alone gains nothing from building it, so
before the index exists a literal has to have fewer than half as many
rows as the new facts. On an 8,400-file TypeScript server with the
packs `suss init` suggests plus the TypeORM pack, this took the rows
read from 35.5 million to 34.5 million, and it saved between 3% and 6%
on a Python, a Ruby and a React project, with byte-identical summaries
everywhere. An evaluation with a tag algebra always reads the new facts
first.

After the first literal, the join picks the order again for each
binding. At every step it looks up how many rows each remaining literal
has under the variables bound so far, and reads the literal with the
fewest. If a literal has no rows under its bindings, the branch ends
there and no other literal is read. A rule like `out(x, y) :- asked(x),
wide(x, y), narrow(x, y)` reads one narrow row and then one wide row,
whichever way it was written. A fixed order that put `wide` second would
read every wide row for `x` and then reject all but one. A negated
literal or a comparison only filters, so the join checks it as soon as
its variables are bound. A literal that shares no bound variable is scanned only when
nothing else is left. The join produces the same rows in any order, so
the ordering changes what a round costs and leaves what it derives
alone. An evaluation with a tag algebra joins in the same order, and a
witness still lists the body in the order the rule was written. When it
read bodies in written order instead, a witness pass over one Rails
project read 8.4 billion rows where the untagged pass read 3 million.

Picking the order at every step means working out, at every step,
which columns of each remaining literal already have a value. That
depends only on which literals have matched so far, so the engine works
it out once per rule and per set of matched literals, the first time a
join gets there. Each variable and constant in a rule gets a numbered
slot, and the join keeps its bindings in one array of those slots. A
step reads the plan for where it is, looks up how many rows each
remaining literal has under the values in its fixed columns, and writes
a match's values into the slots. The bindings used to be a chain of
name and value pairs, so every lookup compared variable names along the
chain and every match allocated a link. The join still picks the
literal with the fewest rows, and the earlier one on a tie, so it reads
the same rows and derives the same facts in the same order. On a
TypeScript service that writes about a thousand summaries, this took a
read from 92 to 86 seconds, and Ruby and Python reads got about 3%
faster.

Ruby and Python run millions of joins that each read one new row, so
what a join costs before it reads anything matters as much as the
steps. A join finds its plan with one lookup, finds the relations it
reads by the plan's number on the database, and an untagged join
reuses the plan's array of slots instead of copying it.

`evaluate` resumes from where it stopped. Call it again with the same
rules after adding facts, and it starts from the facts you added instead
of redoing the whole fixpoint. A caller that goes back and forth between
adding facts and asking questions gets this without doing anything.
Positive rules are monotone, so everything derived earlier still holds.

Negated rules work differently. A new fact can make a negated literal
stop matching, and the conclusion that rested on it has to go. So when
you re-run with negated rules, the engine throws away what the previous
pass derived and works the answer out again from the base facts. Either
way, the database ends up with the answer for the facts it has now.

## Tagging derivations

A fact is normally there or not there. Pass `evaluate` a `TagAlgebra`
and every derived fact also gets a tag: `combine` turns the body's
tags into the head's, and `merge` decides what to keep when the same
fact is derived a second time. This is a provenance semiring in the
sense of Green, Karvounarakis, and Tannen (2007); Soufflé's provenance
mode stores a minimal proof height with the same two operations. Rules
never mention tags. A call without an algebra runs the same as it did
before tags existed.

```ts
const cost: TagAlgebra<number> = {
  asserted: 0, // what an untagged fact contributes
  absent: 0, // what a matched negated literal contributes
  combine: (tags) => tags.reduce((sum, tag) => sum + tag, 1),
  merge: (stored, incoming) => (incoming < stored ? incoming : stored),
};

evaluate(db, rules, cost);
db.tagOf("reaches", ["a", "c"]); // the cheapest derivation's cost
```

`combine` is also handed the derivation itself: the `Rule` that fired,
and one entry per body literal saying which fact it matched, or which
grounded tuple a negated literal checked and did not find. An algebra
that only folds tags, like the cost above, ignores it. The witness
algebra below is built from it.

The relation stores tags beside its facts, keyed the same way, and
never puts a tag in the tuple. If the tag were part of the tuple, an
improved tag would look like a new fact and the fixpoint would never
close. `Database.add` returns "added", "improved", or "unchanged". An
improved fact goes back into the delta, so conclusions built on it are
recomputed with the better tag.

`merge` has to follow these rules:

- Return the stored tag itself, the same value by `===`, when the new
  derivation does not improve on it. Anything else is stored and
  re-derives downstream.
- For recursive rule sets, merge must be a bounded meet: repeated
  merges must stop improving after finitely many steps, the way `min`
  over numbers does. The engine does not check this; an algebra that
  keeps improving keeps evaluating.
- `undefined` is not a valid tag. The store uses it to mean "no tag",
  and `tagOf` returns it for untagged facts.

There are two caveats. Pass the same algebra on every evaluation of a
rule set over a database. A resumed run derives only from facts added
since the last one, so it tags only what those facts reach. Also,
`evaluate` throws if you pass an algebra with rules rewritten by
`deriveOnDemand`, because the tags would follow the demand-transformed
rules instead of the ones you wrote.

## Witnesses, and proofs on demand

The `witnesses` algebra keeps one derivation per derived fact: the rule
that fired and one entry per body literal. Its merge keeps whatever is
already stored. No fact re-enters the delta, so the fixpoint runs
exactly as it does untagged, and each fact's tag stays one small
object. `proofOf` then rebuilds the tree for one fact by walking those
witnesses backward, without re-running any rule:

```ts
import { evaluate, proofOf, ruleLabel, witnesses } from "@suss/datalog";

evaluate(db, rules, witnesses);
const proof = proofOf(db, "reachable", ["util"]);
// {
//   kind: "derived",
//   rule: <the Rule that fired>,
//   premises: [
//     { kind: "derived", ... },              // walked further down
//     { kind: "fact", relation: "calls", tuple: ["helper", "util"] },
//   ],
// }
```

A proof node is one of four kinds. `derived` has the rule and one
premise per body literal, in rule-body order. `fact` is a leaf with no
witness: the caller asserted it, or it was derived without the
algebra. `absence` is a leaf for a tuple missing from the database. It
appears at the root when you ask about a fact that was never derived,
and under a derivation where a negated literal relied on the tuple
being missing. The engine records the absence when it derives the fact,
so a proof can say "and no handles(x) existed" without checking
anything again. `truncated` marks where the walk stopped, at the depth
cap (`maxDepth`, 128 unless you say otherwise) or at a cycle.

Because the first witness stays, the proof you get is one valid proof
and may not be the shortest. When nine derivations reach the same fact,
the stored one is whichever evaluation found first. A different merge,
such as one that keeps the witness with the smaller proof height, would
fit the same algebra interface and leave the walk unchanged.

A proof shows each rule as `ruleLabel` renders it: the `name` you
passed as `rule`'s fourth argument, or the head and body relations, as
in `path :- path, !blocked`. The witness keeps the `Rule` object
itself, so two rules that render alike stay distinct.

## Confidence levels

The `confidence` algebra propagates how sure the run is of each fact,
as one of `"high"`, `"medium"`, or `"low"`. A rule firing takes the
minimum level across its body, so a conclusion is only as sure as its
weakest premise, and a fact derived twice keeps the better level. An
asserted fact without a tag counts as high; to say less, assert it
with a level:

```ts
import { confidence, evaluate } from "@suss/datalog";

db.add("edge", ["a", "b"]);            // high: read from source
db.add("edge", ["b", "c"], "medium");  // a guess somebody should check
evaluate(db, rules, confidence);
db.tagOf("path", ["a", "c"]); // "medium"
```

When a rule is itself a heuristic, its conclusions should be no surer
than the rule. `confidenceWith` takes a level per rule and folds it into
the minimum. A rule the callback returns `undefined` for counts as
exact. Both operations are idempotent, so ten medium steps come out
medium. A matched negation counts as high, because negation here is
exact over the database as computed.

## Deriving only what somebody asked for

A rule set written for a whole program derives every conclusion its
facts support. A caller who asks about one value reads only a handful
of them. `deriveOnDemand` rewrites the rules so that conclusions nobody
is waiting on never get derived. Profiles of suss's resolution rules
showed why this matters: one rule was attempted a hundred and fifty
times to produce fourteen tuples, and the tuples nobody read outnumbered
the ones somebody did by more than ten to one.

List the relations that have to come out whole, and give each of them a
rule that starts at a base relation you assert:

```ts
const rules = [
  rule("reaches", [v("x"), v("y")], [lit("edge", v("x"), v("y"))]),
  rule(
    "reaches",
    [v("x"), v("z")],
    [lit("edge", v("x"), v("y")), lit("reaches", v("y"), v("z"))],
  ),
  rule(
    "answer",
    [v("x"), v("y")],
    [lit("asked", v("x")), lit("reaches", v("x"), v("y"))],
  ),
];

const db = new Database();
db.add("edge", ["a", "b"]);
db.add("edge", ["b", "c"]);
db.add("edge", ["m", "n"]);
db.add("asked", ["a"]);

const program = deriveOnDemand(rules, ["answer"]);
evaluate(db, program.rules);
db.facts("answer"); // [["a", "b"], ["a", "c"]]
db.facts("reaches"); // the chain from a, and nothing from m
```

The rewrite is the magic sets transformation. Each derived relation
gets a companion relation that records which of its rows something is
waiting on. The companion becomes a literal in the rule body, and
demand travels down each body the same way the join binds variables. A
relation nothing asks for is not derived at all, so read back only the
relations you listed.

The rewrite orders each body for demand, and that order can differ from
the written one. At each position it takes the literal with the
most columns already fixed, by a constant or by a variable the head or
an earlier literal bound, and keeps written order between equals. Take
`moduleExport(m, n, v) <- reExports(m, n, m2, n2), moduleExport(m2, n2,
v)` asked with `v` bound. In written order the re-export comes first and
binds `m2` and `n2` off every re-export in the program, so the recursive
call wants `moduleExport` with all three columns bound: one demand fact
per re-export per value asked about. With `moduleExport(m2, n2, v)`
first, the demand stays on `v` and the re-exports come off an index on
`m2`. A body the head binds nothing in starts with its written first
literal.

A column that some rule writes a constant into does not count as fixed.
Such a column is a label, such as a kind or a mode, and has a handful
of values. A literal with only its labels bound matches nearly the
whole relation. Take
`reachesUnder(x, c, a, c3, kind) <- reachesUnder(x, c, p, c2, kind),
paramOf(f, i, p), entersUnder(r, f, c2, c3), callArg(r, i, a)` asked
with everything but `a` bound. Counting the contexts, `entersUnder` has
three columns fixed to `paramOf`'s one, and demand on it with `f` free
asks for every call made under that context, which is every call. With
the label columns left out, `paramOf` goes first, binds `f`, and the
demand on `entersUnder` is for one function.

A constant written in the literal itself does not count as fixing its
column either, for the same reason. In `contains(cls, n, held) <-
initializes(cls, f), storesProperty(f, n, held, receiver)` asked with
`cls` and `n` bound, counting the store kind put `storesProperty`
first, with the property name and the kind fixed, and the demand read
every store of that name before `initializes` bound the function. With
constants left out, the two literals tie at one fixed column each and
written order puts `initializes` first. Summaries came out identical on
five projects, and a Python service read 6% fewer rows.

A relation that some rule asks for with nothing fixed comes out whole.
Every other rule reads those rows too, and nobody asks for part of it.
That lets a rule filter with the relation it derives. Take `near(x) <-
candidate(x), step(x, y), near(y)`. The walk goes forward from each
candidate, and `near` only checks where it arrived. If `near(y)` went
first, as the literal that binds the most, `step` would be asked
backward from every `y`.

A demand doesn't always include every column that is fixed. Take a walk,
which follows a value to everything it leads to:

```
leadsTo(x, z) <- leadsTo(x, y), step(y, z)
comesTo(x, z) <- leadsTo(x, z), func(z)
answer(x, z)  <- compared(x, z), comesTo(x, z)
```

`answer` knows both `x` and `z`, but it asks for `comesTo` with `x`
alone. The recursive rule reads everything `x` leads to before it
compares `z` with any of it, so a demand with `z` in it follows `x` as
far as one without. It also adds a row for each `z` that `x` is compared
with, and one more for each value on the way. Comparing a thousand values
with two hundred objects used to take two hundred thousand demands and
more for the steps, and takes a thousand now. A rule that knows only `z`
still asks from `z`.

`walkEnds` finds these relations in the rules. A recursive rule whose
check reads its own relation first, from the same first value, makes a
walk. The literal after it is the step. A relation whose check reads a
walk first, from the same first value, is a walk too, which is how
`comesTo` gets in. A column that says how a value was followed, such as
the kind in `reaches`, stays in the demand.

The rewrite costs two things. The companion relations are stored like
any other, at a few tuples per value asked about, so a caller who asks
about most of a program ends up deriving more than it would without
the rewrite. The rewrite also rejects negation. A relation derived only
where somebody asked is smaller than the one a negated literal was
written against, so `not p(x)` would match where it should not.

One kind of negation gets through both limits. `notStated("p", x)` checks
a relation no rule derives, so demand never restricts it. The caller
promises to state `p(x)` no later than the other facts the rule joins,
so a conclusion drawn without it is never taken back and the engine still
resumes. The engine throws when a rule derives `p`. It can't check the
promise about order:

```ts
// barrel exports its own `run` over the one `export *` gives it
rule("export", [M, N, X], [
  lit("forwards", M, M2),
  notStated("keeps", M, N, M2), // stated with barrel's own exports
  lit("export", M2, N, X),
]);
```

### Taking a question back

Demand facts stay in the database until somebody removes them. A caller
that asks a thousand questions of one database re-derives all thousand
every time new facts arrive, so the last question costs as much as a
thousand questions.

`program.demandDriven` lists the relations the rewrite restricts, and
`clearRelations` empties them once you have read an answer:

```ts
clearRelations(db, program.rules, [...program.demandDriven, "asked"]);

db.add("asked", ["m"]);
evaluate(db, program.rules);
db.facts("reaches"); // the chain from m, and nothing from a
db.facts("answer"); // a's answers, which nothing took away, plus m's
```

With `retract`, the next run would start again from the base facts,
because a fact leaving the database can remove a conclusion drawn
anywhere. With `clearRelations` the next run resumes. It empties each
relation in one step, dropping the facts, the trie and the column
indexes together, and leaves the database as retracting every fact
one at a time would. By passing these relations, the caller promises
that nothing outside them was derived from them. That is true of the
relations `deriveOnDemand` restricts. Every one of them is derived under
a demand fact, and only the relations you listed as complete read from
them. The complete relations keep what they already contain, which is
the answers you have read.

The resume also needs every cleared row to come back when a later
question needs it. A complete relation has no demand of its own, so a
rule for one passes demand into its body from the literals written
before the derived one. When those are all facts you added rather than
the question, the demand rows depend on no question. Clearing drops
them, and a resumed run derives them again only from facts added after
the clear, so the first question sees them and later ones do not. Write
the literal the question fills first in such a rule:

```ts
// The demand on reaches comes from every edge, asked or not.
rule("answer", [v("x"), v("z")], [
  lit("edge", v("y"), v("z")),
  lit("reaches", v("x"), v("y")),
  lit("asked", v("x")),
]);
// The demand on reaches comes from the question.
rule("answer", [v("x"), v("z")], [
  lit("asked", v("x")),
  lit("reaches", v("x"), v("y")),
  lit("edge", v("y"), v("z")),
]);
```

### Keeping the rows of many questions

Clearing after every question derives the same rows many times when the
questions overlap. A caller can keep them for a while and clear once
there are too many. A question then finds part of its chain already
there, so the new rows no longer show what it depended on. For that the
database keeps notes of which row led to which:

```ts
const notes = new LeadNotes(planLeads(program, new Set(["asked"])));
db.leadNotes = notes;

db.add("asked", ["a"]);
evaluate(db, program.rules);
db.add("asked", ["b"]); // the chain from b is part of the one from a
evaluate(db, program.rules);

const start = notes.leadOf(db.relationOf("asked"), ["b"]);
notes.walk([start], (lead) => {
  notes.rowsBehind(db, lead); // b's rows, and nothing from a alone
});
```

A rule that passes demand on, or fills in an answer, notes the row it
started from beside the row it derived: the question led to the demand
on `b`, and that one to the demand on `c`. A rule that reads the
question starts there, even when the question is last in its body. The
rows that fill in a demand are the most by far, and they get no notes. A
demand row says which columns it fixes, so `rowsBehind` finds its rows
with one lookup.

A rule may use the question and an answer to it in one body:

```
answer(a, c) :- reaches(a, b), reaches(b, c), asked(a).
```

The note has to start at `asked(a)`. The rows of `reaches` are there
because somebody asked, and that may have been another question, so a
note from one of them would charge the answer to the wrong question.
`planLeads` takes the question wherever the body has it.

The rows found this way are the ones the question derives in a database
of its own. A property test compares the two over random rules, facts
and questions, also with facts that arrive between two questions. If
facts alone can fill a demand, the notes miss the rows behind it,
because no question led there, so `resolutionProgram` refuses such
rules.

The notes also miss a value that a rule read from one fact and then
looked for in another that isn't there. In
`answer(x, m) <- asked(x), reads(x, o), imports(o, m)`, `o` is in no
derived row until something imports it. A cache that keeps the answer
has to know about `o`, since a later run may add that import. For such a
caller, `notingLookups` adds this rule to the program:

```
lookedUp(o) <- asked(x), reads(x, o)
```

Its rows are noted like a demand's, so the walk from the question gets
to `o`. It adds a rule for each value a body looks up that only other
facts gave it. A value from the question, a demand or an answer is in a
noted row already. A body needs no rule of its own when another rule
that starts at the same row, and asks for less, writes the same value
down. A caller can leave out columns whose values it doesn't keep track
of, such as names, and a column the rules join to one of those is left
out too.

An answer stays after a clear, and a note on it would keep all the rows
it leads to in memory. So call `forget` when you clear, and start the
next questions with a new `LeadNotes`.

A question with a row budget can run out of it while other questions'
rows are there. The evaluation takes its own rows back, but a retract
sends the rules back to the base facts. `settledBefore` remembers that
the rules had seen everything up to that point, and lets them go on
from there once the question itself is out again.

### Leaving out rules that can't derive anything

A question can't be answered by a rule that needs a relation with no
rows, but the rewrite doesn't know that. For this rule it asks who calls
`f` before the join gets to the empty relation:

```
passes(p, x) <- parameter(f, p), callsTo(f, c), keywordArgument(c, p, x)
```

`liveRules(rules, hasRows)` leaves such rules out before the rewrite. It
goes on until nothing changes, since a relation that only those rules
fill is empty too. It also returns the empty relations it found, and the
caller has to build the program again once one of them gets a row.

### Separate relations for facts and conclusions

Keep the facts you add and the facts the rules derive in separate
relations. When a conclusion is taken back, the engine cannot tell the
two apart. Most Datalog is written with them split anyway.

`retract` of a few facts from a large relation takes each of them out
of the buckets it is in, and leaves the rest of every index alone. It
finds the relation's own tuple objects through a column index already
built, so the list is filtered by identity rather than by looking each
tuple up in the trie. When the facts going are one in sixteen of the
relation or more, or no column has an index yet, it drops the indexes
and the next lookup rebuilds them. Either way the buckets end up in the
order a rebuild would give. The TypeScript store retracts one file's
export rows from the whole project's export table for every file it
reads, and on a large project that used to rebuild the table's index
each time.

### Reading what the rules are waiting on

A caller can also read the demand. `program.demands` lists each demand
relation, the relation it serves, which of that relation's columns
a demand row fixes, in column order, and the relation the rules put the
rows in that were asked for:

```ts
program.demands;
// [{ relation: "reaches", bound: [true, false], demand: "wanted:reaches", fills: "reaches" }]
db.facts("wanted:reaches"); // [["a"], ["b"], ["c"]]
```

A caller that loads its base facts lazily uses this to find out what to
load next. Evaluate, read the demand rows on the relation whose base
facts come from somewhere else, fetch those, evaluate again, and stop
when no demand row is new. The rules then determine what gets loaded,
and the caller never has to guess how far a chain runs.

### Stating a row once a rule looks for it

Some base facts are expensive to work out, and most of them are never
read. A caller can leave those out and give the database a way to find
them by the value in a column:

```ts
const program = deriveOnDemand(rules, ["answer"], ["edge"]);
db.stateLate({
  relations: new Set(["edge"]),
  // Adds every edge with this value there, and says whether one was new.
  state: (relation, column, value) => addEdges(column, value),
});
evaluate(db, program.rules);
```

After each fixpoint, `evaluate` reads what the rules looked for in
`edge`, has those rows stated, and runs again until no row is new. The
answers are the ones it would give with every row stated from the start.
What a rule looks for is mostly a demand row that exists anyway. When it
takes a join to know the value, the rewrite adds a rule that writes it
down.

`state` may be asked for a value only once. A caller that finds a row for
that value later adds it to the database then. When it can't tell yet,
it returns null, and `evaluate` asks again after the next fixpoint.

A row that a rule needs can't be missing without anybody noticing. A rule
that would read every row of `edge` is refused when the program is built,
and `evaluate` refuses rules that read `edge` and were built without it
in the third argument. `lookup` has its rows stated before it reads.
`facts`, `has` and `size` see only the rows stated so far.

The fact sets one extraction produces run to thousands of tuples. If
they grow far past that, replace this evaluator and keep the rule data
model.
