# @suss/differential

A differential fuzzer that checks how faithfully suss extracts. It is an
internal tool, a private workspace package under `tools/`, and never
published.

The full reference covers the architecture, how verdicts are decided,
the tier and corpus protocol, a checklist for extending it to a pack,
the design for JSX and render boundaries, and the path to a second
language:
[`design/docs-internal/differential-fuzzing.md`](../../design/docs-internal/differential-fuzzing.md).

## In one paragraph

The extraction algorithm promises exhaustiveness and "no false
conditions" ([`design/docs-internal/extraction-algorithm.md`](../../design/docs-internal/extraction-algorithm.md)).
This package checks both automatically. fast-check generates handler
programs from a small DSL that is not tied to any framework. Each
program is extracted through the production pipeline (an in-memory
ts-morph project plus the target pack) *and* run in `node:vm` against a
fixed set of requests. A three-valued interpreter evaluates the
summary's transition conditions against each concrete request, and
reports `falseClaim` or `uncovered` verdicts. When a condition is
opaque, the interpreter abstains and never guesses. All framework
syntax is in `target.ts` (`FuzzTarget`). Express and Fastify are
connected, and the sound-tier property runs against both.

## Layout

| File | Role |
|---|---|
| `src/program.ts` | handler-program DSL + framework-neutral renderer |
| `src/generators.ts` | fast-check arbitraries, tiered (sound vs documented-gap) |
| `src/target.ts` | per-pack seam: pack + terminal syntax + module wrapper + vm stub |
| `src/extract.ts` | extraction through the production pipeline (shared in-memory project) |
| `src/execute.ts`, `src/requests.ts` | vm execution + deterministic request batteries |
| `src/interpret.ts` | three-valued Predicate/ValueRef interpreter (future `suss corroborate` core) |
| `src/differential.ts` | adjudicator: `falseClaim` / `uncovered` |
| `src/differential.test.ts` | sound-tier properties (all targets) + gap-rediscovery milestones |
| `src/corpus.test.ts` | permanent shrunk-counterexample corpus |
| `src/jsx/*` | the render boundary: component DSL, TSX transpile + stub `createElement` execution, tree-admissibility judge, its own sound tier / milestone / corpus |
| `src/python/*` | the Python target: Flask/FastAPI program DSL + generators, extraction through `@suss/adapter-python`, a python3 observer harness, and the route-claim adjudicator |
| `src/name-values/*` | random programs that write a few names over and over, run by the language itself, against what the adapter says each read has |
| `src/client-urls/*` | the client URL check: the URL each HTTP client pack claims against the URL the library builds (see below) |
| `src/values-across-calls/*` | programs with several functions in JavaScript, Python and Ruby: the paths suss is sure of against the paths a run sends (see below) |
| `src/edits/*` | random edits to small projects, with changes to the packs of a run and to files that no source imports: `suss extract` may only give back the last run's summaries file when nothing changed |
| `ruby/`, `node/` | the Ruby and JavaScript clients the client URL check asks, each pinned in its own manifest |
| `longrun.mjs` | exploratory random-seed sessions (`node longrun.mjs jsx 800 3`) |
| `fuzzPython.mjs` | the Python differential run (`node fuzzPython.mjs 200 42`); needs python3 with `python/requirements.txt` installed |

## The families under `src/shape`

Each family generates a whole program around one kind of boundary. It
then runs the invariants, and checks that the program is equivalent to
the plainest way of writing the same behavior. Where a generated
program can be run, it runs it.

| Family | What it varies |
|---|---|
| `shapeProgram.ts` | an HTTP registration call: how the handler is written, bound, and reached |
| `componentShape.ts` | a React component: how it is written, bound, and exported |
| `announceShape.ts` | a NestJS controller: how the class announces the boundary |
| `resolverShape.ts` | a GraphQL field: the Apollo resolver map, and the decorated resolver class |
| `envShape.ts` | a runtime-configuration read: where it is and how it is spelled |
| `queueShape.ts` | a queue consumer: how it is built, and how the project configures the subject it responds to |
| `packageShape.ts` | a package boundary: how a function is published and how another package calls it |

The last two write files and read a template or a manifest back from
disk, so they cost several times as much as the in-memory families.
They take smaller samples on each pull request (`SUSS_FUZZ_QUEUE_RUNS`,
`SUSS_FUZZ_PACKAGE_RUNS`), and the scheduled run covers the larger
volume.

## Running

```sh
npx vitest run                          # full suite, CI defaults (fixed seed)
SUSS_FUZZ_RUNS=500 npx vitest run src/differential.test.ts
SUSS_FUZZ_SEED=12345 npx vitest run     # reproduce a specific CI run
npx tsup && node longrun.mjs sound 1500 4 fastify   # exploratory session
node longFuzz.mjs 4000                  # the scheduled run, every family
node fuzzPython.mjs 200                 # the Python differential (needs python3 + python/requirements.txt)
SUSS_FUZZ_NAME_PROGRAMS=5000 npx vitest run src/name-values
npm run check:client-urls               # from the repo root, after npm run build
```

`src/name-values` needs Python 3.11 and Ruby 3.1 or later.
`SUSS_FUZZ_RUBY` points at another Ruby. In a long run about one Ruby
program in 15,000 fails without a mistake in suss: when a `next` goes
through two `ensure` clauses and the outer one raises, Ruby runs the
inner one a second time.

## The client URL check

A client pack tells suss how a library puts a call's path under the
base its client was built with. When that model is wrong, suss reports
the wrong path with confidence, and the pack's own tests pass because
they were written from the same belief. This check asks the library.

`src/client-urls/cases.ts` has the cases. httpx, aiohttp, Faraday and
axios share one table: seven bases (with and without a trailing slash,
with and without a path, with a query) crossed with eleven paths
(absolute, relative, empty, with `..`, with a query, a full URL, a
scheme-relative URL, a template hole), plus five full URLs called with
no base. Net::HTTP has its own table of host and path calls, with and
without a port, and hosts that are not host names.

The suss side writes each case as one function in a small project per
language, runs the built CLI's `extract` with the library's pack, and
reads each client summary's method, host and path.

The library side builds each URL without sending anything:

| Library | How the request is stopped |
|---|---|
| httpx | `Client(base_url=...).build_request(...)` returns the request |
| aiohttp | a trace hook keeps the URL the request starts with, and a resolver raises when the session looks the host up, after every check aiohttp makes before it connects |
| Faraday | a middleware raises with `env.url` before the adapter runs |
| Net::HTTP | `connect` only checks that the address is a host name, and `transport_request` raises with the address, port and request target |
| axios | a `transport` option takes the options the Node adapter would pass to `http.request`; `getUri` is not used because it returns the URL before the adapter parses it |

Both sides come down to a host and a path, since suss does not record
the scheme or the query. Holes match whatever they are called, and dot
segments are compared as each side wrote them. When the library
refuses a base, as aiohttp does for a base whose path does not end in
`/`, suss agrees by leaving the base out. When it refuses the call
itself, suss agrees by recording nothing. A Net::HTTP request target
that is not a path, such as `orders`, counts as a refusal. One that is
a full URL is that URL, because a server reads the target from it
(RFC 9112, section 3.2.2).

Pull request CI runs the check in its checks job, after installing the
clients below. Each side needs its library installed:

```sh
python3 -m pip install -r tools/differential/python/requirements.txt
BUNDLE_GEMFILE=tools/differential/ruby/Gemfile bundle install   # Ruby 3.2 or later
npm ci --prefix tools/differential/node
```

`SUSS_FUZZ_PYTHON` and `SUSS_FUZZ_RUBY` choose the interpreters.
`--library httpx` runs one library, `--json report.json` writes every
comparison, and `--work-dir dir` keeps the probe projects.

`src/client-urls/knownGaps.ts` lists the disagreements suss keeps on
purpose, each with the reason. A case on that list does not fail the
run. The run exits 1 when any other case disagrees, when a library
could not be run, or when a known gap no longer reproduces for one of
its libraries, so a fix also takes its entry off the list.

## Values across calls

```js
let url = "/a";

function refresh() {
  url = "/b";
}

function main() {
  url = "/c";
  refresh();
  fetch(url);
}
```

A run sends `/b`. This check writes programs like that one, runs each
of them 60 times with different random choices, and compares the paths
the runs sent with the paths suss lists for the same request. suss may
be in doubt about a path. The check fails when suss is sure and a run
sent a path that isn't in its list.

The programs share names and objects between functions. They have
`await`, calls nobody waits for, functions that are stored and run
later, functions that call themselves, errors halfway through a
function, and two names for one object. `program.ts` describes a
program once, and each language has a writer for it, so a mistake found
in one language is tried in all three.

| File | What is in it |
|---|---|
| `generate.ts` | the random programs, one for each seed |
| `cases.ts` | programs written by hand, each with a path that one of its runs has to send |
| `innerNames.ts` | programs where a block, a loop or an inner function has a variable with the name of one around it |
| `found.ts` | the smallest programs that random runs came down to |
| `knownFailures.ts` | what suss is still wrong about, for each language |

The test fails on a new mistake, and also when a known one is gone, so
a fix takes its entries off the list. To look for more, pick a language,
a first seed and a number of programs:

```sh
cd tools/differential
npx tsx src/values-across-calls/survey.ts ruby 101 100
npx tsx src/values-across-calls/survey.ts ruby cases
```

The first command prints the smallest program behind each mistake. It
needs Python 3.10 or Ruby 3.1 for programs in those languages, and
neither needs a library installed. Outside CI, the test skips a language
whose interpreter is missing.
