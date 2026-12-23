# @suss/adapter-python

Read a Python codebase with [suss](https://github.com/nimbuscloud-ai/suss).

suss reads both sides of every call in a repository and reports where the two disagree. A client might ask for a field the route stopped returning, a status might go unhandled, or a queue might have no consumer. It reads the code itself, without a model or network access. This package reads Python. It parses with tree-sitter, binds names the way Python does, and records what each route declares and what each handler reaches.

## Install

```bash
npm install --save-dev @suss/cli
```

The adapter ships inside the CLI, so there is nothing else to install.

## Read a FastAPI service

```bash
npx @suss/cli extract --lang python -f fastapi -f sqlalchemy -f requests -o summaries/python.json
npx @suss/cli check --dir summaries/
```

`suss init` reads your requirements file or pyproject and writes those two commands out for your own project.

## What it reads

- FastAPI and flask-restx routes, including a decorator a project re-exports through a wrapper module. It takes `response_model` and `status_code` as the declared contract.
- A body's shape from its annotations, the way the value is sent as JSON. An enum class whose bases reach the stdlib `enum` module, through project bases or a module that re-exports it, reads as the values its members serialize to. Python's rules decide which names are members: a name written `_sunder_`, `__dunder__` or `__private`, a function, a descriptor, `nonmember(...)` and a name `_ignore_` lists are not. `auto()` counts from 1, or gives the lower-cased name in a `StrEnum`, and a mixin such as `str` converts each value. A `Flag` reads as an integer, since a value can combine members, and an enum whose members do not all settle reads as its mixin's type, or as unknown. `Literal[...]` reads as the values it lists, with an enum member in it read as that member's value. A `TypedDict` key may be left out under `total=False` or `NotRequired[...]`, and each base keeps its own `total`. `tuple[int, str]` is an array of either type, `NewType("UserId", int)` is `int`, `Annotated[T, ...]` is `T`, and `list[int] | None` is the union of its sides. Not covered yet: an enum or a `TypedDict` written with the functional API, as in `Enum("Status", "OPEN CLOSED")`; a member whose value is a negative number, which widens the enum; and an enum member written into a returned dict, which reads as unknown.
- A model of the library a route validates and serializes with, in the direction the route reads it. A pack says which classes are models, and which settings, keywords and generators decide a key. A response has the keys the library sends and a request has the ones it accepts. One model can have two definitions, under `Parcel@...:response` and `Parcel@...:request`. What the route's decorator says about the response is part of the first key. A request that may use either of two keys for a required field has both, each optional, and the record lists the pair under `requiredAnyOf`, since the request needs one of them. A key that suss can't settle is the attribute's name, and the summary lists it under `unsettledKeys` in its metadata, with the definition it's in, the reason, and whether it's the key's name, whether it's sent, or the type of its value that didn't settle. A finding that rests on one of those keys is low confidence with the reason. That covers an alias generator the project wrote, a config or an alias suss can't follow, an `AliasPath`, and a method that sends the whole model. It also covers a project function that passes `**kwargs` on to `Field`, because the evaluator doesn't follow what was put in them. Not covered yet: a generic model with its type argument, as in `Page[Parcel]`, a class written through its module, as in `schemas.Parcel`, and a pydantic dataclass.
- The body a route returns when it has no response model, read through the value evaluator the paths use. In `return {"status": status}`, `status` has the values its writes leave it with where the return reads it, and a name the evaluator can't settle is unknown. A dict the function changes after writing it, with `update` or by handing it to a call, may send more keys than it was written with. Not covered yet: a name bound by unpacking, as in `status, note = pick()`, and a name a loop writes, which both read as unknown.
- What a route with a response model sends for the value its handler returns. The library validates the value and sends what the model serializes. A returned local or dictionary reads as the model. A response built in the handler, or by a project function it calls by name, is sent as it is: a `JSONResponse` sends its `content`, and suss doesn't read the body of any other response. A value a method gives back is taken to be the model's. Where the model doesn't accept what the handler writes, the body keeps what the handler wrote. Where the value may be a response, the body is left unread. Either way the summary lists why.
- The path a route is served under. It composes `include_router` prefixes through any number of mounts, including a mount written inside a function or spread out of a dictionary.
- SQLAlchemy calls, `requests` / `httpx` / `aiohttp` call sites, what a file reads from the environment, and what a handler calls out to. These are recorded as facts that the checker's rules run over.
- The body fields a client reads off a response, through whatever name it gave the parsed body: `order = resp.json()` then `order["customer_name"]`, `resp.json().get("customer_name")`, or `json.loads(resp.text)["customer_name"]`. A read counts when its key settles to one string. A field with something else to use for it, as in `body.get("message") or body.get("error")` or `body.get("message", "failed")`, isn't one the client needs. The extractor's DESIGN.md says how a value is followed back to the request.
- A statement the project wrote as SQL. The statement can go to a function the library exports, as with SQLAlchemy's `text`, or to a method on a client object the library gave the project. The value evaluator reads the statement, so an f-string, or a table name kept in another module's constant, reads the same as one written out at the call.
- Environment reads written through a project helper. With `def env(key): return os.environ[key]`, a call to `env("DATABASE_URL")` is a read of `DATABASE_URL`, however many helpers the name passes through on the way. The helper can be what a factory returned, as in `env = make_reader()`. It can also read through an environment object it received, as when `make_reader(os.environ)` returns `lambda name: env[name]`. Three cases are not covered: a name built with an f-string (`env(f"{prefix}_URL")`), a name the helper takes off a dict, and a helper built by `functools.partial`.

How each of those is decided, and where it stops: [how the Python adapter reads a project](./DESIGN.md).

## Reading a value

Code outside the facility never reads a node's text to find out what a value is. `values/evaluator.ts` is the evaluator. `evaluatedValue` runs the statements ahead of an expression and returns what it comes to. `stringValueOf` returns the string when the value settles to one, so a path built out of an f-string or a module constant reads the same as one written out. `facts/resolve.ts` works out where a name came from, with `writtenValueOf` and `originsOf`. The literal readers in `ast.ts` (`stringLiteralValue`, `booleanLiteralValue`) are for the places where a literal is written out in the source. When one of them cannot read a spelling, add the case to the evaluator's lowering or to the resolution rules. `npm run check:readers` at the repo root fails on a reader written beside a call site instead. [`design/docs-internal/style.md#reading-a-value`](../../../design/docs-internal/style.md#reading-a-value) has the rule.

## Where it fits

It depends on `@suss/extractor`, `@suss/behavioral-ir`, `@suss/datalog`, `@suss/resolution` and `@suss/recognize`, and parses with `web-tree-sitter` through the extractor's grammar loader. Every Python pack is a `PythonPack`, from the route packs to the clients and pytest. A pack's `@suss/recognize` declarations run over the ops this adapter builds from its facts. Nothing in this package hardcodes what a particular library's decorators are called.

`grammar/tree-sitter-python.wasm` is a checked-in binary, and the build does not produce it. [Where it comes from](./grammar/README.md).

## More

- [Documentation](https://suss.sh/)
- [Python and Ruby](https://suss.sh/guides/python-and-ruby)
- [Every pack suss ships](https://suss.sh/packs/catalog)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-python.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
