# How the Python adapter reads a project

`@suss/adapter-python` reads a Python project's routes, outgoing calls, database work and environment reads into summaries. The sections below describe how it decides each of those and where it stops. For what the package is for, see the [README](./README.md).

## Path templates

A pack declares which syntax its library uses for path parameters, under `pathParamSyntax`. The adapter reads two. `"braces"` covers `{name}` and `{name:converter}`, the syntax FastAPI gets from Starlette. `"flaskConverters"` covers `<name>`, `<converter:name>`, and `<converter(arguments):name>`, the syntax flask-restx gets from Werkzeug. With either one, the adapter rewrites the path into the IR's plain-brace form and treats the parameters in the template as path parameters. Each library's `path` converter takes the rest of the path, slashes included, so `{rest:path}` comes out as `{rest*}`, since Starlette's matches nothing too, and `<path:rest>` as `{rest+}`, since Werkzeug's needs at least one character. Any other converter takes one segment.

When a pack declares nothing, the adapter keeps its paths exactly as written and does not treat any parameter as a path parameter. When a pack declares a syntax the adapter has no reader for, the adapter still discovers its routes, but gives them no path and records a gap. Packs written against 0.3 relied on brace parsing applying to every path, so those packs now have to declare `"braces"` explicitly.

## Which expression is the app

A route is a decorator, and whether it counts depends on the object the decorator is called on. `@app.get("/x")` is a route when `app` was built by calling what FastAPI exports. When `app` is some other object with a `get` method, the decorator is nothing. So for every decorator, discovery has to find out what built the object it is called on.

The rules in `@suss/resolution` work this out for every decorator. They follow the value through a binding, a property read, an import or an argument, and return the one call that built it. `originOf` then reads which module that call's callee was imported from. The TypeScript adapter asks the same rules the same question, so when the rules gain a way to follow a value, both languages get it.

The lexical binder on its own would find the app at module level and nothing else. It records only a name written directly in a body's own statement list, and it does not resolve attributes, so it finds neither app here:

```python
class Holder:
    def __init__(self):
        self.app = FastAPI()

    def wire(self):
        @self.app.get("/health")     # no scope has a binding for self.app
        def health(): ...

try:
    app = FastAPI()

    @app.get("/health")              # a name written inside a try is not bound
    def health(): ...
except RuntimeError:
    pass
```

When a name is assigned two constructions, the rules return both. Keying a route on the wrong app is worse than keying it on none, so nothing picks one of the two.

Both packs find their routes through the route table each declares under `routes`. `@suss/recognize` composes that table once over every file of the run: each decorator called on an app, an `Api`, a router or a namespace, and each `include_router` or `add_namespace` call that mounts one onto another, wherever it is written. Discovery then builds a unit from what the table says each decorator declares, and the table's words say why a route has no path. A name assigned two routers gives a route a reason that says so. A name assigned two apps serves the route under the path both put in front of it, and when they put different paths there the route gets none. A decorator written as a name the file imports from one of the pack's modules, such as a wrapper module a dependency stub says re-exports the library, is served at its own path.

The adapter adds three Python facts for this. A method's receiver binds to the class the method is declared in, so `self.app` is the value the class assigns to `app`. An assignment written inside a method body binds its name; the class walk used to skip these. And an import of a package the repo cannot read still records which module the name came from. Without that, the adapter could not tell `FastAPI()` apart from a constructor of the same name that the project wrote itself.

## How a prefix is read

A mounted route's path comes from prefixes written in up to four places: the object the mount is called on, whatever that object was built from, the router's constructor, and the call that mounts it. All four go through one reader, and a given spelling means the same thing in each place. Fixing one place or one spelling at a time got this wrong three times, so the tables below cover every combination.

Every cell describes what the library itself does. We read that off the library's source and then confirmed it against a running app, using `url_map` for flask-restx and the route table for FastAPI.

**At the constructor** (`Namespace(path=...)`, `APIRouter(prefix=...)`):

| Written              | flask-restx serves         | FastAPI serves             | What suss records                                                            |
| -------------------- | -------------------------- | -------------------------- | ---------------------------------------------------------------------------- |
| nothing              | `/` + the namespace's name | the route path, no prefix  | unstated, and the path the pack says the library makes from the name         |
| `"/orders"`          | `/orders` + the route path | `/orders` + the route path | stated                                                                       |
| `"/orders/"`         | `/orders` + the route path | the app does not start     | stated, trailing slashes trimmed where the pack declares it                  |
| `"/"`                | the route path, no prefix  | the app does not start     | stated, and trimming leaves nothing                                          |
| `""`                 | `/` + the namespace's name | the route path, no prefix  | unstated where the pack declares a no-value prefix unstated, otherwise stated |
| `None`, `False`, `0` | `/` + the namespace's name | the app does not start     | unstated where the pack declares it, otherwise unreadable                    |
| a name, a call, or an f-string the evaluator settles | whatever it evaluates to | whatever it evaluates to | stated, with the string it settles on                     |
| anything the evaluator cannot settle | whatever it evaluates to | whatever it evaluates to | unreadable                                                   |

**At the mount** (`add_namespace(ns, path=...)`, `include_router(router, prefix=...)`):

| Written              | flask-restx serves                                   | FastAPI serves                                     | What suss records                                     |
| -------------------- | ---------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------- |
| nothing              | where the constructor put it                         | the constructor's prefix + the route path          | unstated                                              |
| `"/api"`             | `/api` + the route path, replacing the constructor's | `/api` + the constructor's prefix + the route path | stated                                                |
| `"/api/"`            | `/api/` + the route path, kept as written            | the app does not start                             | stated                                                |
| `""`                 | where the constructor put it                         | the constructor's prefix + the route path          | unstated where the pack declares it, otherwise stated |
| `None`, `False`, `0` | where the constructor put it                         | the app does not start                             | unstated where the pack declares it, otherwise unreadable |
| a name, a call, or an f-string the evaluator settles | whatever it evaluates to              | whatever it evaluates to                           | stated, with the string it settles on                 |
| anything the evaluator cannot settle | whatever it evaluates to             | whatever it evaluates to                           | unreadable                                            |

The two libraries differ on one point, and each library's pack declares which way it goes. flask-restx checks whether the path is truthy, so in both places all four no-value spellings mean the same as writing nothing. FastAPI requires a string, so an empty string is an ordinary prefix that adds nothing, and the other three stop the app from starting.

The reader then uses the result like this. A stated prefix goes into the path. At a flask-restx mount it takes the place of the constructor's. An unstated one adds nothing, unless the pack declares with `defaultPath` what the library makes a path from, as flask-restx does from a namespace's name.

What an unreadable prefix does is each pack's choice too, and a name that does not read counts as one:

- **FastAPI's routes abstain.** The route keeps its name and has no path, and the summary records why.
- **flask-restx's routes keep the rest of their path.** The pack declares `unreadPrefix: "keepsPath"`. The summary then has low confidence, with a reason such as "The router this route is declared on declares a prefix that is not a string literal, so the path here may be missing a prefix or have the wrong one". A finding about the route repeats that reason at low confidence. A route that several mounts serve is in doubt only under the prefix that did not read. When the rest of the path is only parameters, `@suss/extractor` drops it and gives the same reason.

Either way the summary's `unreadPath` says what is still known, in `fits`. `suss check` lists a call that such a route may take, and goes on reporting the others. Only the part after the last prefix that did not read counts as known. With a blueprint at `/api/v1`, an `Api` whose prefix did not read and a route `/orders/list`, the kept path is `/api/v1/orders/list` and `fits` is `/{path*}/orders/list`, because the missing prefix goes between the two. A path given at a mount goes in place of the namespace's own, so when it did not read the namespace's path is left out of `fits`. When the decorator's path did not read and every prefix did, `fits` is everything below the prefix, such as `/admin/{path*}`.

`api.namespace("orders")` builds a namespace and adds it to the API in one call. Its arguments are the constructor's, so the first table covers it.

The trailing-slash rows differ between the two places. flask-restx trims at the constructor and not at the mount, because only the constructor's path goes through the property that strips the slash. The pack declares trimming for the constructor.

### The object the mount is called on

flask-restx serves a route under the prefix of the object `add_namespace` was called on, ahead of the namespace's path and the route's. That object has two prefixes of its own: one written on it, `Api(prefix=...)`, and one written on the Flask blueprint it was built from, `Blueprint(name, __name__, url_prefix=...)`. The library joins the blueprint's prefix, the `Api`'s prefix, the namespace's path and the route's path by concatenating them and dropping the falsy ones, so nothing is stripped at either of these two places.

The tables below have no FastAPI column. A FastAPI app has no prefix of its own and the pack declares none, so the object adds nothing.

**At the blueprint** (`Blueprint("api", __name__, url_prefix=...)`):

| Written | flask-restx serves | What the reader records |
| --- | --- | --- |
| nothing | the rest of the path, no prefix | unstated |
| `"/api/v1"` | `/api/v1` + the rest | stated |
| `"/api/v1/"` | `/api/v1/` + the rest, and Werkzeug serves it at the merged `/api/v1/...` | stated, and the composed path is merged |
| `"/"` | the rest of the path, once the merge collapses the doubled slash | stated, and merging leaves nothing |
| `""`, `None` | the rest of the path, no prefix | unstated |
| `False`, `0` | the app does not start: Flask hands the value straight to `rstrip` | unstated |
| a name, a call, or an f-string the evaluator settles | whatever it evaluates to | stated, with the string it settles on |
| anything the evaluator cannot settle | whatever it evaluates to | unreadable |

**At the `Api`** (`Api(bp, prefix=...)`):

| Written | flask-restx serves | What the reader records |
| --- | --- | --- |
| nothing | the blueprint's prefix + the rest | unstated |
| `"/extra"` | the blueprint's prefix + `/extra` + the rest | stated |
| `"/extra/"` | the same, concatenated as written, and Werkzeug serves it at the merged path | stated, and the composed path is merged |
| `""`, `None`, `False`, `0` | the blueprint's prefix + the rest | unstated |
| a name, a call, or an f-string the evaluator settles | whatever it evaluates to | stated, with the string it settles on |
| anything the evaluator cannot settle | whatever it evaluates to | unreadable |

**At the registration** (`app.register_blueprint(bp, ...)`):

| Written | flask-restx serves | What the reader records |
| --- | --- | --- |
| nothing | where the blueprint's own `url_prefix` put it | the blueprint's prefix |
| `url_prefix="/over"` | `/over` + the rest, replacing the blueprint's | stated, in place of the blueprint's |
| `url_prefix=""` | the rest, replacing the blueprint's with nothing | stated, in place of the blueprint's |
| `url_prefix=None` | where the blueprint's own `url_prefix` put it | the blueprint's prefix |
| anything the evaluator cannot settle | whatever it evaluates to | the blueprint's prefix, in doubt |
| registered on another blueprint | the outer blueprint's prefix in front of everything | abstain |
| registered twice | flask-restx refuses to start | abstain |
| never registered | nothing at all | the blueprint's prefix |

Only `None` counts as writing nothing here. An empty string is a prefix of its own, which is why the pack declares `nullUnstated` for the registration and `unstated` everywhere else.

When the run finds no registration, the route keeps the blueprint's own prefix instead of abstaining. The registration may be in a file outside the run, and using the prefix the blueprint was built with makes the same claim the constructor already makes.

### A call that spreads a dictionary

`Api(**build_authorizations())` and `include_router(router, **options)` spread a value the call does not write out. The reader skips the spread and reads the keywords that are written, so the routes underneath keep their paths.

That leaves one case the reader cannot see. If the dictionary sets the prefix keyword itself, the composed path is wrong, and nothing in the output says so. Reading the prefix as unknown would be correct, but it would cost every route under every call that spreads a config dictionary, and that is most of them. The fix is to carry the uncertainty through to the summary instead of picking one of the two readings.

### Repeated slashes

A prefix written with a trailing slash leaves the composed path with two slashes. Werkzeug serves such a rule at the merged path and redirects the written one, so `/api/v1//orders` is reached at `/api/v1/orders`. flask-restx's table declares `joins: "merged"`, and every path the table composes, and every route path discovery puts after a prefix, has its repeated slashes merged. Starlette does not merge them, so FastAPI's table declares `asWritten` and its paths stay as composed.

## The paths through a body

A route produces a transition for each place it returns or raises. The files in `body/` write down what a function does as steps. The shared reader in `@suss/extractor` makes statements out of the steps, and the shared engine walks those. All languages have the same steps, so the order things run in is decided in one place.

Python's own part is `paths/bodyQuestions.ts`. The reader asks it for the text of a test, for the calls that end a path, and whether an `except` takes what a raise raises.

| Python | On a path |
| --- | --- |
| `if` / `elif` / `else` | one condition per test, with the false tests before it |
| `while`, `for` | the condition `some iteration of:` for what a round returns or raises. `while True` has a path past it only through a `break` |
| a loop's `else` | runs unless the loop was left by a `break` |
| `try` / `except` / `else` / `finally` | `catch` for each `except`. An `except` gets a raise in the body when its class fits |
| `except*` | a `try` of its own around the one before it, since one group of errors can run several |
| `with`, `async with` | nothing, except when its object stops errors (below) |
| `match` / `case` | one condition per case. `case _` and a case with only a name are what's left when no other case fits |
| `assert` | nothing. The paths go on after it as if its test always held |
| `x = find() or abort(404)` | the condition of each operator, ternary or comprehension clause around a call that raises |
| Python 2 statements, and an `except` whose class has to be computed first | no conditions. When a path ends inside one, the paths of the whole function aren't read |

A case's condition compares the subject with its pattern, so `case "put" | "patch"` under `match verb` reads `verb == "put" or verb == "patch"`. A literal or a dotted name is compared with `==`, and `None` with `is`. A class, a sequence or a mapping pattern matches some other way, which the condition vocabulary cannot say, so it stays opaque and quotes the source, `verb matches Point(x=0)`. A guard is joined with `and`. `paths/caseArms.ts` reads a case once for the text of the condition, and for `predicateOf`, which writes the comparison.

A context manager may swallow what its body raises. `contextlib.suppress` swallows the classes it's called with. A raise under any other manager is an outcome of the function, which is right for a lock, a file or a session and wrong for a project's own manager whose `__exit__` returns true. When a `with` leaves on every path and code follows it, that code can only run after a swallowed raise, so it stays an outcome, under `catch`:

```python
with session.begin() as tx:
    return save(tx)
return None  # reached under catch
```

So a handler written this way:

```python
def get(self, order_id) -> dict:
    if not found:
        return {"error": "nope"}, 404
    return {"a": 1}, 200
```

comes out as two transitions: the 404 gated on the opaque condition `not found`, and the 200 gated on its negation.

### A branch that ends by raising

Most frameworks let a route end a request by raising, and the client then receives whatever status the raised call was given. A pack lists the library's callables that do this under `responseStatusCalls`, along with where each one takes its status from:

```ts
responseStatusCalls: [
  {
    callee: "fastapi.HTTPException",
    statusKeyword: "status_code",
    statusArgument: 0,
  },
],
```

`callee` is the module and name as the file imports them. For a method, `callee` is the method's name and `on` is the origin of the object it's called on, so `ns.abort(404)` matches when the rules say `ns` came from `Namespace(...)` or `api.namespace(...)`, in this file or another. Matching on the module keeps a project class that is also called `HTTPException` from counting as FastAPI's. A `raise` of one of these becomes a transition that responds with that status. So does a bare call to one written as a statement on its own, which is how Flask's `abort(404)` ends a request. An entry with `raises: true` is a callable that raises by itself, and a call to it ends the request anywhere in an expression, as in `find(id) or abort(404)`. So this handler:

```python
@app.get("/items/{item_id}")
def show(item_id: int):
    if item_id > 10:
        raise HTTPException(status_code=404, detail="missing")
    return {"id": item_id}
```

comes out as a 404 under `item_id > 10` and a 200 under its negation. A handler that only raises comes out as that one response, without the decorator's status.

A `raise` of a value built somewhere else reads the status the call that built it was given. That covers a name assigned `HTTPException(401)` at the top of a module, and a call to a project function that returns one, as in `raise unavailable()` where `unavailable` returns `HTTPException(410)`. A `return` of a name or a project call whose value is one of the library's response objects, such as a helper that sets a header on a `JSONResponse(status_code=503)` and hands it back, reads that response's status the same way.

A response entry's `defaultStatusCode` is what the library sends when the call gives no status, 307 for Starlette's `RedirectResponse`. It's used ahead of the decorator's status, because the library sends a response a handler returns as it is. A project subclass of one of these classes gets the status that reaches the library's constructor, through each `__init__` on the way. The decorator keyword in `responseClassKeyword`, FastAPI's `response_class`, says which class a plain returned value is sent as, and that class's default applies when the decorator states no status. The adapter claims no status when a call spreads `*args` or `**kwargs` that may include one, or when the two sides of a returned conditional send different ones.

Any other value a handler returns goes out with the status its decorator states, or the library's default, and so does running off the end of the body. What the other returns send doesn't change that: a route that returns `JSONResponse(x, 404)` on one path and a dict on another sends 404 and 200. When suss can't read the body's paths, each return still gets a transition with its own status. The end of the body gets a status only when every return sends the same one, because the run may never get there.

A return's body is the value it returns, read by the sound value evaluator, so a body never lists a value the function can't send. A name is read when every write to it is an assignment the run reaches in order, outside a loop, a `try` and a `with`. Any other name is unknown, and never a type named after the local. A dict the function changes after writing it stays open. A response entry with `bodyKeyword` or `bodyArgument`, FastAPI's `JSONResponse(content=...)`, sends that argument as its body, read the same way. Any other response of the library's sends a body the adapter doesn't read, and never the route's response model. When the function has one return and that return states a status or a body of its own, it keeps its own transition instead of the decorator's.

When the adapter cannot resolve a status to a number, it reports the status as the text it was written as. The transition then records that a status was set without claiming which one. A `raise` of anything the pack does not list still becomes a transition, with the exception type on it and no status, because only the framework decides what response that exception turns into.

### A status set on the response before it's returned

A route can set the status on a response object and return later:

```python
@app.post("/items", status_code=201)
def create(response: Response):
    if exists():
        response.status_code = 200
    return {"ok": True}

def get(self, item_id):
    resp = make_response(jsonify(item))
    resp.status_code = 404
    return resp
```

A pack lists the attributes that set the status in `statusWrites`, and the classes the library hands a route as a parameter to set one on in `injectedTypes`, FastAPI's `Response`. Each assignment of one of those attributes on a plain name is a mark for the path engine, so `create` above comes out as a 200 when `exists()` is true and a 201 otherwise. A return sends the last status its path set on one object:

- A return of a name a library response was built into, `return resp`, uses the status set on that name.
- A return of a library response built in place, or of a value with a status of its own such as Flask's tuple, keeps its own status.
- Any other return, and the end of the body, uses the status set on an injected parameter, ahead of the decorator's.

When suss can't read the body's paths, it doesn't know which of them set a status. A return that would send one set on its path then has no status, with a gap that says why.

The status goes through the same evaluator as a status argument. Flask's `make_response(body, 201)` is one of the pack's `responseConstructors`, so it gives its status the way `JSONResponse(status_code=201)` does.

### A condition on a list or a dict

```python
def create(rows):
    errors = []
    first, second = check_rows(rows, errors)
    if errors:
        raise HTTPException(status_code=400)
    return {"id": first.id}
```

An empty list is false, so whether this route can return 400 depends on what `check_rows` did to `errors`. A condition settles only when the container can't have changed since it was made. `values/containerUses.ts` reads each statement for the names it uses, and the evaluator stops knowing what is in the container behind a name once a statement uses it in any way that isn't in this table.

| Use of `box` | Why it can't change the container or give it away |
| --- | --- |
| `if box`, `not box`, `x if box else y`, `assert box`, and `and` or `or` in a test | Python asks the container for its length, and the answer is a bool |
| `box is x`, `box is not x` | it doesn't run any code |
| `x in box`, `x not in box` | `list`, `tuple` and `dict` compare or hash `x` and their entries, and don't pass the container to either |
| `box == []`, `box != "a"` and the like | the other side is a literal, and a literal's class is one of Python's own. Any other value may have a class with an `__eq__`, and Python calls that with the container |
| `box[k]`, `box[1:]`, read | the key is asked for its hash or its index. What comes out is an entry, or a copy |
| `for x in box`, `[x for x in box]`, `*box`, `**box` | they hand out the entries |
| `f"{box}"` | a list, tuple or dict asks each entry for its `__repr__`, and an entry is passed only itself |
| `return box`, where `box` is a local | the function has ended, so the caller's name is the only one left. A parameter may still have the caller's name as well, so returning one isn't in the list |
| `f(box)` as a statement, as what a plain assignment or a `return` is given, or awaited in one of those | the evaluator makes that call itself. It follows the argument into a function it runs, where that function's own statements are read the same way, and stops knowing the container for any other call |

The list is about `list`, `dict` and `tuple` themselves, because those literals are the only objects the evaluator follows. A subclass comes from a call, and a call the evaluator doesn't run gives an unknown value. An entry can be anything. One with a `__repr__` or an `__eq__` that changes things still can't reach the container, because it was never given it. Code that finds an object without being given it, through `locals()`, `gc` or a frame, is not covered.

The code in a nested function, a lambda or a generator runs later, when the name may be bound to a container made after that code was written. So a name such code uses in any way not in the table is unknown from the assignment that binds it, when the code is written before the assignment or in the same loop. In code that runs later, and in a `finally`, returning a name or passing it to a call is not in the list.

The order of the statements counts. A guard above the statement that changes the container still settles, and the one below it doesn't.

### Keying anything on a node

tree-sitter hands back a fresh wrapper object every time a child is read, so two reads of one node are never `===` and a plain `Set` or `Map` keyed on a node matches nothing. Use `NodeSet` and `NodeMap`, which key on the node id. `npm run check:style` fails a build that keys either one on a node.

## The body of a function

`src/body/` turns a file into bodies: one for the file, and one for each
function, class and generator expression in it. The README in
`packages/resolution/src/body` says what a body is, and these are the
parts that are special to Python.

```python
ids = [row.id for row in rows if row.ok]
```

```
~ write t1 = []
~ loop over rows
    declare row
    write row = item
    if row.ok is true
    ~ write next place of t1 = row.id
  write ids = t1
```

- A comprehension is a loop with a variable of its own. A generator
  expression is a function that gets its first collection, because its
  loop runs when somebody asks for a value.
- A `with` is a `try`. Whether it goes on after an error is up to its
  object, `handler for what t1 decides`.
- A default value runs where the `def` is, so it's kept in a variable
  unless it's a literal. The function starts with an `if` for each one.
- A class body is a body too. A function in the class doesn't see its
  names, and neither does a comprehension.
- `match` is a `switch`. A body can't ask how long a list is, so
  `case [first, second]:` has a test that suss doesn't know the result of.
- `except*` is `unknown`, because more than one of them can run for one
  error. suss then expects any part of the `try` to run any number of
  times, in any order.

`kinds.ts` lists every kind of node in the grammar, and a test fails when
a new version of the grammar has one that isn't there.

## What a rewritten name has at each read

```python
router = APIRouter(prefix="/v1")

@router.get("/ping")      # the first router
def ping(): ...

router = APIRouter(prefix="/v2")
app.include_router(router) # the second one
```

A local that one assignment gives its value has the key of that value
wherever it's read, also in a function inside. In `case = get_case(id)`,
every read of `case` has the key of the call. The local has no fact of its
own, and no rule has to follow it. These names keep a key of their own:

- a parameter, and what a `for`, a `with` or an unpacking gives, because
  there's no expression for the value
- a name at the top of a module, because other files import it by name
- a local with a type, `case: Case = get_case(id)`, because the type is a
  fact about the name
- another name for a name, `kept = case`, because a summary may show what
  the source calls the value, and two locals can't share one key for that

`localWithValue` gives the local that a value's key belongs to. A pack may
ask how something is written: whether a call is chained on another one in
place, or whether an argument is a name. For such a question the answer is
still the local.

When a function or a module writes a name more than once, the reads after
the same write share a key, which binds to what the name has there. The
answer comes from the function's body. The resolution package's DESIGN.md
describes the walk that works it out.

`suss ask why` shows the step through every name, so its session keeps a
key and a `binds` for each local and for each of those reads
(`keepEveryName`).

- A method can run from the first mention of its class on, and a
  function or a lambda from the first mention of its name. One with a
  decorator can run from where it's written, since the decorator is
  given it.
- A `with` whose manager is `suppress`, `assertRaises` or
  `assertRaisesRegex` may leave its body early. suss takes any other
  manager to let an exception through.
- A name keeps one key for all its reads when an `import` in the file
  gives it a value, since the walk doesn't list imports as writes.
- A comprehension's variable isn't the function's, even when they have
  the same name. Each of its reads gets an element of its own loop.
- A name that a class body writes belongs to the class, and the rest of
  the body reads what the class wrote, also in the default of a method.
  A read before the first write gets the module's, even when a function
  around the class has one, because that's where Python looks. When the
  class writes a name more than once, a read has every value.
- What another file imports is still the name as a whole: the last write
  when every write is a statement of the module, and any of them when one
  is in a branch.

`tools/differential` runs random programs under python3 and checks that
every value a read got is one the walk lists.

## What a body calls out to

A pack declares the requests its library sends with `@suss/recognize`'s `httpRequests`, which compiles to the pack's `requestRecognizers`. The recognize package's DESIGN.md, under "A request a library sends", says how a chain reads one call.

The adapter hands every call in every function in a file to each pack's hooks, with the ops over the run's facts, so `requests.get`, a bare `get` imported from the package, and `session.get` on a value built by one of the library's constructors all match the same chain. The URL goes through the value evaluator and `pathOf` from `@suss/values`, the same reading a route's path gets, so an f-string and a name defined elsewhere in the project both resolve to the path they spell out. A name is keyed by its scope and has no node, so the fact source reads the URL at the argument the call writes, and a name assigned twice before two calls gives each call its own URL. Before discovery reads a file, it settles what every receiver in it was written as in one round, which the hooks then read without asking the rules again.

The enclosing function becomes a `client` unit bound to that method and path, and each pack's units come together, in the order the packs run. A function that makes two calls is a client of both. A call at module level has no function to belong to, so it stays an invocation effect on whatever unit contains it.

A URL that says nothing about where the request goes still makes a request, so its function is a client with no path. That covers a URL suss cannot read at all and a path made only of holes and slashes, such as `f"{base_url}{path}"`, unless suss read some of the host, as in `f"https://keys.example.com/{kid}"`. `statedRequestPath` in `@suss/values` makes that call for the Ruby and TypeScript readers too, so the three agree. A binding with no path pairs with nothing. When the URL comes from the class's constructor, each construction is tried first, and the client with no path is what is left when none of them says where the request goes.

A pack also declares which members of the response object contain the status, the success flag and the body. Those member names go on the summary. The adapter walks the caller's body the same way it walks a route's, so when the caller tests one of those members, the test becomes a path whose condition refers to that member. `suss check` reads the status in that condition and reports a caller that handles a status the other side never sends. For that to work, a condition records a member as the name it starts from plus the members read off it. Without that, nothing could find the status in the condition.

`paths/predicates.ts` turns these ways of writing a test into the comparisons they mean, so the reader of a status needs one form:

| Written | Read as |
| --- | --- |
| `r.status_code == HTTPStatus.NOT_FOUND`, `requests.codes.not_found` | a comparison with 404. The standard library's numbers are in `stdlib/httpStatus.ts`, and a pack lists its library's under `statusCodeConstants` |
| `r.status_code in (404, 410)`, or a list, a set or a name for one | an equality with each value, joined with `or`. A collection with a value suss can't tell stays opaque |
| `r.status_code in range(200, 300)`, `200 <= r.status_code < 300`, `r.status_code // 100 == 2` | the two bounds, joined with `and` |
| `status = r.status_code` and then `status == 404`, `(status := r.status_code) == 404` | a comparison on `r.status_code`. A local that more than one statement sets keeps its own name. So does a copy of anything but the response's status, such as `before = task.status`, because the program may have changed `task` by the time it tests `before` |
| `requests.get(url).status_code == 404` | a comparison on the member of that call, with the call's text, so two calls with different arguments are two tests |
| `r.is_error` | the bounds the pack gives under `statusRanges` |

A test inside one statement makes two paths as well when it is on the status: `return r.json() if r.ok else None`, and `return r.ok`, which gives back true on one path and false on the other.

`r.raise_for_status()` is a raise that only happens sometimes. The pack says which statuses it returns for and which class it raises, and the lowering writes the call as an `if` with that raise in it. The path engine then treats it as any other raise, so an `except` that catches the class gets the paths where the status failed.

## What a body does with the database

The SQLAlchemy and SQLModel packs declare their chains with `@suss/recognize`: one for each of the library's query types, and one for the functions a statement is built with. A chain on a query type starts at a value the adapter's fact source types as one of them:

```ts
storageCalls({ system, client: typed({ from: ["sqlalchemy.orm"], named: ["Query", "Session"] }), clientAt }, { outermost: true })
  .methods({ add: WRITE, commit: WRITE })
  .otherwise(READ)
```

The type comes from the method behind the call when the project wraps the library, which is how the adapter reads a project's own wrapper. A measured Flask service imports `sqlalchemy` in 50 files, and every one of its 157 queries still goes through a base class the call sites never import:

```python
# in the project, not in the library
class Base:
    @classmethod
    def query(cls) -> Query: ...

class Orders(Base): ...

# in a handler, importing neither the base nor SQLAlchemy
found = Orders.query().filter_by(id=1).first()
```

A recognizer keyed on the import does not find any of those queries. Following the call to `Base.query` and reading its declared return type finds all of them. The hop from the subclass to the base comes from `contains`, which reads `holdsProperty` and adds what a base class declares.

A chain is one operation, so the three calls above are one read, at the last call. The method the chain ends with decides whether it is a read or a write. When a base and a subclass both declare the method that starts the chain, it resolves to two definitions and nothing is typed.

A chain also matches when the name it starts on is declared as one of the query types where the chain is written. That covers a parameter annotated `db: Session`, a local bound by `session = Session()` or `with Session() as session:`, and a project function whose return annotation says `Session`. Where the source annotates nothing, the resolution rules follow the name to what built it. So `db = open_session()` matches on the `Session()` inside `open_session`, even though that function annotates no return. The type has to come from the pattern's module or a module inside it, through however many aliases and re-exports the project put in between, so a project class that happens to share the name does not match. `sqlalchemy.orm.session.Session` is the class `sqlalchemy.orm` re-exports, and a project may import it from either. The same goes for a statement function and for the module a project method's file imports its return type from. A chain that starts with one of the methods that touch no rows of their own records nothing: `execute` runs a statement whose own chain is the read or write, and `close` manages the session.

A statement built from a function the library exports has no project method in between whose return type the adapter could read. So the pack's statement chain starts at a call of `select`, `insert`, `update` or `delete` imported from the library, and the rules find where the name came from, so a project module that re-exports `select` still counts. The function itself is the operation, so `update(User).where(...).values(...)` is an update however the chain ends.

`fields` comes from the columns a query spells out off its own model, `User.id` in `select(User.id, User.email)` but not `token.sub` in `session.get(User, token.sub)`, and from the keywords of a `values` call, `name` in `.values(name="x")`. `selector` comes from what every other call in the chain selects rows by: the keywords, `id` in `filter_by(id=user_id)`, and a column of the chain's own model compared with `==`, `tenant_id` in `where(User.tenant_id == t)` or inside `and_(...)`. Only the calls the chain makes count. A call written inside an argument, `timedelta(hours=h)` or a subquery's own `where`, picks no rows of this chain, and a joined class's column, `Account.kind` in `query(Order).join(Account).filter(Account.kind == k)`, is not a column of the model the access is on. A column of the chain's own model compared any other way picks rows too, `expires` in `filter(Token.expires >= now)` or inside `or_(...)`, so it goes in `selector` the way a SQL `WHERE` column does. Only an `==` comparison says what value the column is given, so only those columns get a provenance slot. Raw SQL passed to `text` is read as its own effect, with the kind and table taken from the statement.

The value each of those columns is given is recorded too, and the summary says where it came from. For `text`, a `:tenant` placeholder takes its value from `.bindparams(tenant=t)` on the statement or from the dictionary handed over beside it, `session.execute(stmt, {"tenant": t})`, and a `?` from its place in a tuple or list handed over the same way.

The two questions about where values came from, which input a guard reads and where a column's value came from, are asked for every route in a file at once, and for every reached function in a file at once. Asking them for every function in a file instead read 16% more rows on a FastAPI service, because the storage reading it takes to find the columns asked questions of its own about functions nothing summarizes.

## A statement the project wrote as SQL

Some libraries run a statement the project wrote as SQL instead of building one. SQLAlchemy exports a function for this, and the pack declares it with `@suss/recognize` (the section after this one) as a bare call of a function the file imported, with the places a statement's values are bound:

```ts
sqlStatements({ system, dialect: system, client: imported({ from: ["sqlalchemy"], named: ["text"] }) })
  .calls({ statement: { at: 0 }, parameters: [
    { of: [{ to: "chained", method: "bindparams" }], keywords: true },
    { of: [{ to: "passedTo", at: 0 }], at: 1, keyword: "params" },
  ] })
```

A cloud warehouse gives the project a client object instead, and the statement goes to a method on it. A pack declares that the same way, and the client's origin is `declaredBy` the client's module, which this adapter settles from the class of the receiver:

```ts
sqlStatements({ system: "gcp.bigquery", dialect: "bigquery", client: declaredBy("google.cloud.bigquery") })
  .methods({ query: { statement: { at: 0, keyword: "query" } } })
```

`receiverTypes.ts` works out the class of the value a method is called on, and the ORM chains use the same code. It takes the annotation written beside the name. Where there is none, it asks the rules which call assigned the name. So a client built in one module and called in another still matches, and so does one that a project factory returns. The class may be written as a plain name the file imported, `Client`, or as an attribute on an imported module, `bigquery.Client`, and both resolve to the same module and name.

An annotation says the name is one of the class, and the adapter records it that way, as `instanceOf(name, annotation)`, for a parameter and for an annotated assignment. A method called on the name then resolves to the one the class declares, and an unannotated helper that its callers pass the name to gets the same class.

A class-body assignment is recorded one of two ways. `TABLE = "orders"` is a plain attribute that every instance shares, so it is `holdsProperty` and a read through `self` or through any instance finds it. `is_admin: bool = False` is a field default in a dataclass, a pydantic model or an attrs class, whose generated constructor lets each construction give its own value, so it is `declaresDefault`. A field default is read only off a construction written with no arguments, which is what `callArgCount` records for every call. `settings = Settings()` reads its defaults, and a handler taking `account: Account` reads none.

An annotated attribute on a plain class is shared like `TABLE`, since nothing generates a constructor that could replace it. The adapter records it as `declaresDefault` all the same, and says which classes are plain: `plainClass` for a class written with no decorator, no keyword and no base but `object`, and `extendsOnly` for one written the same way over a single base, which the rules find plain when that base is. Any decorator or any other base list leaves the class unrecorded, because `@dataclass` can be imported under another name and a library base can generate a constructor. So a dataclass, a pydantic model, a `NamedTuple` and an attrs class keep their field defaults off the instance without a pack saying anything. A class over a library base that generates nothing, such as `Exception` or `ABC`, stays unread as well.

Reading a property runs its getter, so the adapter records what the getter returns under the property's name, one `holdsProperty` row per `return`, and a read finds that value rather than the getter function. The setter and the deleter are not recorded under the name at all. A def is a getter when it is written under `@property` or `@functools.cached_property`, or when the class body writes a `@name.setter` or `@name.deleter` for its name, which covers a library's own kind of property without the adapter knowing the library.

A statement is read through the value facts and, where they write neither a literal nor a template, through the value evaluator (`partsOf` on `pythonFactSource`), so an f-string, a `+`, and a constant another module defines all read the same as a statement written out at the call. A piece the evaluator cannot settle becomes a parameter, which the statement would have had in that place anyway. A pick's `path` lists the keys to follow when the statement is inside a dictionary: `["query", "query"]` for a method taking `configuration={"query": {"query": sql}}`. A method that takes a table name instead of SQL is a `storageCalls` chain whose container is `qualified`.

Nothing in the project states what one of the library's methods returns, so the adapter does not infer it. A chain like `hook.get_client().query(sql)` matches because the pack's origin says so: `returnedBy("get_client", declaredBy(HOOK_MODULE))`.

The chains on a session, a query and a statement record their accesses under one name, `python-storage`, and the adapter's `storage.ts` runs them over every call of a body. A chain's first call is the first call of the chain written in place, `Orders.query()` as well as `db.query(User)`, and the calls after it pick rows. A declared access whose container comes out null gets one container per construction from that first call's `self.model`, a rule the chain cannot state, since only the adapter knows how a repository is built. A read left with no container and none per construction records nothing, since no other side could pair with it, while a write such as `db.commit()` keeps its access. A body lists those accesses in the order it makes the calls, before what other declared packs read in it. A hook compiled from a chain read at its last call says `claimsChainStart`, and the adapter then marks the chain's first call as read for the reach walk. A chain that starts with a method recording nothing, `db.execute(stmt).scalars().all()`, matches with no access, so its first call is marked as well.

For a table written as `project.dataset.table` or `dataset.table`, the adapter puts the last part in `container` and the part before it in `scope`. A part the statement left as a parameter contributes nothing. So a name whose group part is unsettled keeps `scope` at `default`. A table that is unsettled itself gets a hole, `archive_{table}` for an f-string that puts `table` after `archive_`, or no container when nothing says where the value comes from. `BEGIN`, `COMMIT`, and the other statements that do not touch a table do not produce an effect.

## A pack declared with `@suss/recognize`

A pack written with `@suss/recognize`, such as `storageCalls` or `sqlStatements`, compiles to hooks that read only the ops on their context. A `PythonPack` takes those hooks as `invocationRecognizers` and `accessRecognizers`, the same two lists a TypeScript pack has. TypeScript runs the second list over tagged templates as well, and Python has none, so both lists run over every call in a body. They run inside `bodyStorage`, so their effects are kept and placed the way the storage chains' are. A hook that throws on a call makes nothing of that call, and the failure goes on its pack's tally with the file and line, as a TypeScript recognizer's does. The run goes on.

Each hook gets the ops from `@suss/recognize/ops` over this run's facts. `pythonFactSource` hands those ops what only Python can read: a literal off its node, a name through the value evaluator, an import's origin through `originsOf`, and what a name was written as through `writtenValueOf`. A bare name is keyed by its scope and has no node of its own, so a name is read through what it was written as. Python declares no method types, so a `declaredBy` origin is checked against the class of the receiver, which `receiverTypes.ts` takes from its annotation or the call that built it. A `typed` origin takes the same class, and also accepts a receiver written as a call to a project function that says it returns one of the origin's types, in a file that imports one of its modules: `Orders.query()` with `def query(cls) -> Query`. `classNameOf` reads a model through `modelNames.ts`, and a storage chain asks it for both a column's class and its container, so the two come out under the same name.

### A callback a declared pack claims

A `callbacks(...)` chain with `unitWhenInPlace` compiles to a `subUnits` hook, and a `PythonPack` takes it as `subUnits`. The hook asks its context for the calls a function runs, matches each one the way the recognizer does, and claims the callback when the source writes a lambda there. In `jobs.later(lambda: notify())`, the function around the call records the schedule when the chain says `.schedules(...)`, and the lambda gets a summary of its own with `notify` on it and the metadata the link declares. A function passed by name, as in `jobs.later(notify)`, is recorded on the schedule, and the hook does not claim it. `pythonFactSource` says a lambda is written as a function, and hands the hook the lambda's node.

Python reads a unit's body while it discovers the unit, so nothing knows yet which functions are parents. The claims are kept for the run instead, in `subUnits.ts`. The first time a reader lists a function's calls through `bodyCalls`, every pack's hook runs over that function. From then on the lambdas it claims are left out wherever that body's calls are read: its invocation effects, its storage work, the calls the declared hooks see, the tasks it enqueues, and the requests that make it a client. `bodyCalls` finds the run's claims through its facts, and every reader passes them. A read of the environment and a print were never read inside a lambda, so a claimed lambda's stay off its parent too. The context lists the calls through the shared `runsCall` rule, which TypeScript asks too, so the calls inside a lambda are listed as well. A lambda claimed inside another claimed lambda therefore belongs to the same parent, and each one's summary leaves the other out. A hook that throws claims nothing in that function, and the failure goes on its pack's tally, as a TypeScript hook's does.

Any function whose body the readers list can be a parent: a route, a module export, a caller, or a function the call walk reached. Once every summary is assembled, each summary at a function with claims runs the hooks again with its own name and kind, and gets one summary per claim, such as `enqueue.jobs.later#0`. The claim's summary has no inputs and one return, since a lambda cannot raise. Its effects are the calls the lambda's expression makes, with no preconditions, and everything a function's body is read for besides its calls: the environment it reads, its storage work and what the declared hooks make of its calls, what it prints, and the tasks it enqueues. A request the lambda makes is the lambda's, so the lambda is the client of that route, under the claim's name with the function's own name in front. A claim is reachable internal code, as in TypeScript, so a lambda in a route is not a client of that route. It takes its parent's binding only when both serve and the binding stays in the process with no key another unit could call it by. The walk that follows calls still reads the lambda as part of its parent, so a function only the lambda calls is still reached, the claim's calls are placed where the parent's are, and a call in the lambda the walk could not follow is a gap on the parent.

A file's cache record does not store claims, so a run with a `subUnits` hook never replays a file after an edit. It reads every file again. A run where no file changed is still served whole from the cache.

## What a model query gives back

A handler also uses a query to get an instance of one of the project's own model classes, and the methods it then calls on that instance are project code:

```python
item = session.get(Item, item_id)
item.deactivate()
```

Nothing in the run declares `get`. SQLAlchemy declares it, and the adapter does not read SQLAlchemy. So a pack states what its library's calls return as words, one for each base a model's ancestry can reach:

```ts
words: {
  givesBackOne: [{ base: "SQLModel", method: "first" }],
  givesBackOneOfArgument: [{ base: "SQLModel", method: "get", argument: 0 }],
  givesBackOneOfImport: [{ module: "sqlmodel", name: "select", argument: 0 }],
}
```

While it reads the run, the adapter adds each of these to the facts:

```
givesBackOneOfArgument  SQLModel  get     0
givesBackOne            SQLModel  first
givesBackOneOfImport    sqlmodel  select  0
```

The shared rules read those facts. In Python the class is passed as an argument, where a Rails finder is called on the class itself. So `givesBackOneOfArgument` says which argument has the class. That argument has to reach one of the bases, and this keeps `config.get("timeout")` from matching. A function called on its own, `givesBackOneOfImport`, is also keyed on the module it was imported from, because a project can define a `select` of its own.

Once the class is settled, the rest of the chain is method calls on that receiver, and `givesBackOne` covers it one method at a time. `session.query(Item)` is one `Item`, `.filter(...)` off that is one again, and `.first()` after that is one more. The SQLAlchemy pack writes these words from a list of base names and methods with `modelWords`, so each method is stated once for every base.

The bases cover the three ways SQLAlchemy and SQLModel let a project declare one. `class Base(DeclarativeBase)` and `class Item(SQLModel, table=True)` give the name written in the class list, which the adapter records as `extendsNamed`. `Base = declarative_base()` gives the name of the function that built it. The shared rules reach that name through the call that assigned `Base`.

## What a relationship reaches

A pack's class-body declaration lists the callables a library provides for a field that points at another model, under `fields.association.madeBy`: SQLModel's `Relationship` and SQLAlchemy's `relationship`, each as an `imported` origin. Each becomes an `associationConstructor(module, name)` fact. Separately, the adapter records a fact for every class-body field assigned from a call, whichever call it is:

```
fieldCall  app/models.py:40-260  items  app/models.py#Relationship  app/models.py#Item
```

The third column is the callable and the fourth is the class the field refers to. Neither fact is specific to Python, and neither decides which fields are associations. A shared rule in `@suss/resolution` joins the callable through `comesFrom` and keeps the ones a pack declared, so a project function that happens to be named `Relationship` matches nothing. Because the adapter does not decide, it records a fact for nearly every field: 1046 of them on a measured SQLAlchemy service, of which 191 are `relationship` and the rest are `Column` and pydantic's `Field`. Deciding in the adapter would put the pack's vocabulary there.

The class comes from the annotation when there is one, with the wrappers removed: `list[Item]`, `List[Item]`, `Optional[Item]`, `Item | None`, `Mapped[Item]` and `Mapped[list["Item"]]` all refer to `Item`. A forward reference in quotes gets the same key as the bare name, so the module's imports resolve it either way. With no annotation, the call's first argument gives the class, as in `participants = relationship("Participant")`.

The shared rules take it from there. `user.items` resolves to one `Item`, and a `select` over it or a call on one of its elements composes the same way as for any settled class.

## Where a mount is written

Almost no service mounts anything at the top level of a module. It builds its routers or namespaces there, each with a literal prefix, and registers them inside the function that builds the app, often by looping over a list that another function built:

```python
def create_app():
    app = Flask(__name__)
    api = Api(app)
    for namespace in loader.load_namespaces():
        api.add_namespace(namespace)
    return app
```

So suss looks for mounts inside function bodies as well as at the top level. The route table reads every router, namespace and mount the facts follow, a class method's included, and a name the mount reads after it is assigned a second router is the second router, as Python runs it.

A mount inside a `for` goes one of three ways, depending on whether suss can tell which routers the loop covers.

| The loop reads | What suss does | Why |
| --- | --- | --- |
| a list or tuple of bare names, `for ns in [orders, users]` | mounts each of those names, exactly as a mount call that named it would | every element is a name the existing one-hop rule already follows |
| the modules of a package or the files of a folder, `for found in pkgutil.iter_modules(routers.__path__)` | mounts the router of each module, with the prefix its turn of the loop gives | the files are on disk, and the section below says how suss reads them |
| anything else, `for ns in loader.load_namespaces()` | mounts nothing, and every router it never saw mounted by name records the loop as the reason | no file shows which routers the call returns |

The table takes a loop over a call the rules settle on a list, such as `for r in loader.load_routers()` where `load_routers` returns `[orders.router, users.router]`, as that list. It reads the first row a little wider: a list mounts each item that comes to a router, so `[orders, build_extra()]` still mounts `orders`, and a list that has an item the table cannot follow is read as the last row. A loop that takes each element apart, `for name, router in pairs`, is the last row too.

Claiming a path for the last row would mean two guesses at once: that this router is in the collection at all, and that the mount states no prefix that would replace or extend the router's own. A wrong path is worse than no path here. A claimed path pairs the route with a contract on the other side, and every check after that treats the path as fact, with no way to tell it apart from a path suss followed all the way.

The last row does improve the explanation. A router nobody mounts by name used to report "is never mounted through a single variable binding in the files read", which sent a reader looking for a registration that was sitting in the app factory all along. When suss saw a loop it could not enumerate, the reason now says so instead. It points at the fix that works: list the routers out in the source, or give suss the list.

All three rows were checked against a running app. A loop over a literal list serves each namespace under its constructor path, the same paths the direct mounts serve. A `path=` written on the mount inside the loop replaces every namespace's own path, which is one more reason not to treat a loop's mount as an ordinary registration.

#### A loop over the modules of a package

```python
for found in pkgutil.iter_modules(routers.__path__):
    module = importlib.import_module(f"app.routers.{found.name}")
    app.include_router(module.router, prefix=f"/{found.name}")
```

`facts/folderLoads.ts` works out which module `import_module` gives each time the loop runs, and states one `imports` fact for every file, as a written import has. A condition that skips a module counts, so a loop with `if found.name.startswith("_"): continue` leaves those out. `values/folderRows.ts` has what `os.listdir`, `glob`, `pathlib` and `pkgutil` give, and `TimesRun` in `@suss/values` lists the times.

The facts say which modules `module` may be, and that isn't enough for the prefix: every router would get every prefix. So the route table asks the call for `eachTime()`, which gives the same call once per module with that module's router and prefix. `folderTimes.ts` has that part.

The files come from the list of files the run reads, so a module added to the package is a change to the run by itself.

suss doesn't mount anything when it can't read the call for one of the times, such as when the folder's name is in an environment variable. It doesn't read a function that yields the modules, `werkzeug.utils.find_modules` or `__import__` either. `def include_all(app, package)` is read when the call to it is in the same file, because `TimesRun` looks at one file.

If suss throws an error on such a loop, it leaves that loop unread and lists the function around it in `RunUnread.functionsUnread`. The rest of the file is read as always.

### A mount inside a function runs only if the app calls that function

A mount at a module's top level runs on import, so it applies whenever the module loads. A mount inside a function is only a candidate, because suss cannot tell which functions the app calls. That goes wrong in a repo with a test factory next to the app factory:

```python
def create_test_app():
    app = FastAPI()
    app.include_router(router, prefix="/test")   # only tests call this
    return app


def create_app():
    app = FastAPI()
    for r in loader.load_routers():              # what production runs
        app.include_router(r)
    return app
```

Taking the only mount suss could follow would put the route at `/test`, where no request ever arrives. So suss drops a mount written inside a function when it also saw a loop it could not enumerate somewhere outside that function. The route abstains, and its reason mentions both the function and the loop.

Both conditions matter. Counting only loops keeps the ordinary case working: two factories that each register their own routers by name do not compete, because neither could have registered the other's routers. Counting only a loop in a *different* function keeps a factory working when it mixes an explicit registration with a loop, since both run whenever that function runs.

A module-level mount is never dropped this way. It runs whichever factory the app calls.

The route table checks it for every mount above the router a route is declared on as well as that router's own, so a route on a router mounted at the top level onto one that is mounted inside such a function claims no path either. Its reason says the router is mounted through a chain of routers suss cannot compose.

### A mount on an app that its function drops

A function can build a second app, mount the project's router on it, and then let it go:

```python
def build_test_app():
    test_app = FastAPI()
    test_app.include_router(router, prefix="/t")   # test_app is never returned
```

Once the function returns, nothing refers to `test_app` any more, so no request can reach `/t` whether or not anything calls the function. suss does not record that mount. The router keeps whatever paths its other mounts give it.

The app's name has to be written once, from the construction, in the function that mounts on it. Then FastAPI's route table asks the shared `passedOn` rules in `@suss/resolution` where the app goes, through the table's `unlessDropped`, and their DESIGN.md lists the facts they read. A router a function builds and drops is left out the same way. A return or a `yield`, an argument such as `serve(test_app)`, a second name or an object that takes it, an `or`, a conditional or parentheses around it, and a property that is itself passed on, as in `serve(test_app.router)`, all pass the app on. A lambda counts as returning its body, so `lambda: test_app` passes the app on as well.

Storing the app on any object's property (`holder.app = test_app`, with `holder` a parameter), storing it under a key (`apps["t"] = test_app`) and entering it in a `with` statement count too, and so do a tuple written without parentheses (`return test_app, client`), the element of a comprehension, a dictionary value under a computed key, and a parameter default on a nested def. A write through a parameter is stated as an unplaced `storesProperty`, which no rule places on an object.

Calling a method on the app keeps the mount unless the pack registers something with that method: a verb such as `get`, the mount method `include_router`, or a wrapper decorator such as `middleware`. `test_app.run()` may serve the app from inside the function, so the mount stays. Calling the app itself keeps it too.

A read the facts do not record looks like no read at all, and then the mount is dropped when it may serve. So a spelling that passes a value on needs a fact before this check can see it.

flask-restx's table drops nothing. Its `Api` serves through the app or blueprint it was built from or handed, so what happens to the `Api`'s own variable says nothing about whether the app is served.

A route declared straight on such an app is left out the same way, since no request can reach it either:

```python
def build_test_app():
    test_app = FastAPI()

    @test_app.get("/health")   # not reported
    def health():
        pass
```

Discovery asks the same question through `routeOnDroppedApp` before it builds the route's unit, and the route is reported again as soon as the function returns the app, runs it, or hands it anywhere.

### A mount only tests run

A test often mounts one of the project's routers on an app of its own:

```python
def test_lists_orders():
    app = FastAPI()
    app.include_router(orders, prefix="/api")
    assert TestClient(app).get("/api/orders").status_code == 200
```

That says where the test serves the router, and nothing about production. So suss leaves out what a test's calls say about a router, a namespace, an `Api` or a blueprint that production code makes, whether the test mounts it, registers it, or passes its own app to a production function that adds the routes. The route comes out as it would with the tests deleted. A router that a test makes keeps the path the test gives it.

`isTestFileIn` says which files are tests. One of them counts as production's when a production file imports it, directly or through other files. `filesOnlyTestsRun` in `@suss/resolution` works that out from the `importsFile` facts.

## What a file reads from the environment

`os.environ` is part of the standard library, so the adapter recognizes reads of it without a pack. Each read becomes the same `config-read` interaction that the TypeScript adapter emits for `process.env.X`, on the `runtime-config` binding, and is spelled `os.environ["X"]` whichever way the source wrote it. The runtime-config checker pairs those reads against what a template declares for the function the file runs in.

The spellings are a read chain declared with `@suss/recognize`, in `stdlib/environment.ts`: `os.environ` read only at a key, since it is a mapping whose members are its methods, the getter `get`, the function `os.getenv`, assignments that change nothing, and reads through a helper. The adapter compiles the chain once and hands it every subscript, attribute and call in a body, over the value facts, which every run therefore states. The rule for whether a read copes with a missing value asks the chain what each test reads, so the rule and the chain agree on what counts as a read, and the value evaluator's rows for `os.getenv` and `os.environ.get` are made from the chain too.

| Python | Recognized as | Defaulted |
| --- | --- | --- |
| `os.environ["X"]` | a read of `X` | no |
| `os.environ.get("X")` | a read of `X` | no |
| `os.environ.get("X", "d")`, `os.environ.get("X", default="d")` | a read of `X` | yes |
| `os.getenv("X")`, `os.getenv("X", "d")` | a read of `X` | as above |
| any of these followed by `or` (`os.environ.get("X") or "d"`) | a read of `X` | yes |
| `if os.environ.get("X"):`, `if "X" in os.environ:` then `os.environ["X"]` in the branch | a read of `X` | yes: used only where a test passed |
| `x = os.getenv("X")` in a function, then `if x is None: return ...` and `x` after it | a read of `X` | yes, when every use of `x` comes after a test passed |
| `x = os.getenv("X")`, then `x` used both inside and outside `if x:` | a read of `X` | no |
| `if os.environ["X"]:`, or `x = os.environ["X"]` then `if x:` | a read of `X` | no: the subscript raises before the test runs |
| `if not os.getenv("X"): raise ...`, or `if x: return x` then `raise ...` | a read of `X` | no: a missing value ends in a raise |
| `import os as _os`, `from os import environ, getenv` | the same reads, through the alias | |
| `os.environ[name]` where `name` is a parameter | a read with no name here, and a read at each call that supplies the name (below) | |
| `os.environ.get(f"{prefix}_X")`, `os.environ[opts["key"]]`, `os.environ.get(KEY)` | a read with no name: the run doesn't show which variable that is, and a key kept in a name is read the same way at a subscript and at a getter | |
| `os.environ["X"] = "1"`, `os.environ["X"] += "1"`, `del os.environ["X"]`, `"X" in os.environ` | nothing: a write or a membership test | |
| `os.environ.get("X") or os.environ.get("Y")` | `X` defaulted, `Y` not, since `Y` is the chain's last resort | |

A read inside a route body goes on that route's summary. A read at module level, or in a class body, runs when the module is imported, so it goes on a `module-init` summary named after the file, one per file. A read inside a function that a route reaches through its calls goes on that function's own summary (see below). A read inside a function that nothing discovered and nothing reaches is reported nowhere, because nothing in the run shows when that function runs.

A file gets that `module-init` summary when its module scope reads the environment or calls a project function, and no summary at all when it does neither.

### A read through a project helper

A service that reads its environment through a function of its own writes no variable name at the read:

```python
# settings.py
def env(key, default=None):
    return os.environ.get(key, default)

# db.py
DATABASE_URL = env("DATABASE_URL")
POOL_SIZE = env("POOL_SIZE", 5)
```

The adapter records two facts, and the rules combine them. `readsKeyed(site, o, x)` records that the read at `site` takes the entry of `o` whose key `x` works out to, for any container. `environmentObject(w)` records that `w` is written as `os.environ`. The shared rules in `@suss/resolution` derive `wantedEnvKey(site, x)` from the two. When `x` depends on a parameter, the shared walk in `@suss/recognize` goes from call to call until one of them says the whole name, across files and through any number of helpers. Its DESIGN.md, under "A value the callers fill in", has the steps.

Keeping the two facts separate lets a read count when it is taken off something other than `os.environ`. `make_reader(os.environ)` returning `lambda name: env[name]` reads the environment through a parameter, and a scan of the helper's file would miss it, because that file never writes `os.environ`. `runtimeValue(w, o)` starts from the object instead and follows it through the names assigned to it and the parameters callers pass it to. A keyed read off any of those is an environment read.

The query is keyed on the environment objects. A project writes `os.environ` in a handful of places and has thousands of parameters that something could be passed to. So the run seeds `wantedEnvObject` once with every environment object the adapter recorded, fills in the callers of the reads it finds, and keeps the result: for each call, the reads whose variable name it decides. `os.getenv(name)` has no container, so the adapter records the `os.getenv` reference itself as the environment object and records the read against it.

At `env("DATABASE_URL")`, the chain asks the fact source which reads the call decides, and that is one lookup in the result. The name is whatever the evaluator gives for the read's own key with the call's arguments in place, so a helper that puts `APP_` in front of the name gives `APP_DATABASE_URL`. A name that suss can't work out is a read without one, with the reason in `unread`.

A variable has a fallback when every read the call reaches supplies one, or when the caller wrote an `or` of its own around the call. Both calls above are defaulted, since `os.environ.get(key, default)` returns `default`. So is `env("HOST") or "localhost"` against a helper that raises. When two reads inside the helper look up the same variable, the call gets one read, and it is defaulted only if both of them are.

The read is reported at the call, in the caller's unit. A call at module level lands on that file's `module-init` summary, and a helper called from two units gives each unit its own read.

The callee can also be a value instead of a name the project declares, as long as the value comes from a call the project makes. `env = make_reader()` then `env("A")` reads `A`, whether `make_reader` returns a nested `def` or a lambda. The reader asks what the callee returns as well as what it resolves to, and one rule states that calling a name a factory assigned runs the function that factory returned.

A helper that is passed the environment itself works too: `make_reader(os.environ)` returning `lambda name: env[name]`, and the same through any number of calls. The argument has to resolve to `os.environ`; a plain dict reads nothing. The chain reads only what the source spells as the environment, so a read in that helper's own body copes with a missing value by the rule for any read: `env[name] or "x"` does, and a test on `name in env` before it doesn't count.

A helper built by `functools.partial` is out of scope.

In a project where every read writes out its own variable name, no expression is treated as the environment, and the reader never asks anything at a call.

## What a command prints, how it exits, and which flags it takes

These are the standard library, so the adapter reads them the way it reads `os.environ`, with no pack.

`print(x)` writes to stdout, and to stderr when `file=sys.stderr`. `sys.stdout.write(x)` and `sys.stderr.write(x)` write to the stream they name. Each becomes a `stream-write` interaction on an `io` binding, the effect the Node pack records for `console.log`. A `print` whose `file` is a helper's parameter writes to the stream a caller passes it, and one whose `file` no stream reaches writes to a file and is left alone. `print(json.dumps(report))` records the report's shape with `serialized: json`, and so does a template that puts only whitespace around the `json.dumps` call. The payload is what the call passes by position, so `print(a, b, sep=",")` writes two values.

The spellings are two stream-write chains declared with `@suss/recognize`, in `stdlib/streams.ts`, which the same dispatch as the environment chain hands every call in a body. A stream is read the way the facts spell it, so `from sys import stderr as err` writes through `err` too, and a stream kept in a local or passed to a helper's parameter writes to that stream wherever the helper writes to it.

`sys.exit(n)`, the builtins `exit(n)` and `quit(n)`, and `raise SystemExit(n)` end the process. The calls do so anywhere in an expression, as in `ready() or sys.exit(1)`. A reached function has one transition, because nothing tells its paths apart. One that ends the process, or raises a call some pack in the run lists under `responseStatusCalls`, has its paths read one at a time instead, through the same lowering a route uses. Each exit is then an `exit` transition, and each such raise the response it sends, with the conditions that lead to it. Any other raise in it is left out. A route that calls the function sends that status too, as the extractor's DESIGN.md describes under "The throws of the functions a unit calls". No code exits 0 and a message exits 1, as Python does. `sys.exit(main())` makes `main`'s return the exit code: the value each exit hands over seeds the shared `wantedExitSink` question over the run's facts, and every function it reaches gets `metadata.process.exitCodeFrom: "return"`.

`parser.add_argument("--dir")` followed by `parser.parse_args(argv)` records an input read of `--dir` off `argv`, the parameter the parser is handed, and a positional argument becomes a read of its position.

## What a route, or a module loading, reaches

A route's body calls project functions, and those call others. Each function a route reaches this way gets its own summary of kind `library`, bound as `function-call` with `transport: "in-process"` and `recognition: "reachable"`. That summary lists the calls, environment reads and database work in the function's own body. Each invocation effect on a route or a reached function records, in `summary`, which summary the call lands on. A reader answering "what does this route reach" follows `summary` from one unit to the next and never has to match a name. The TypeScript adapter runs the same walk and produces the same output.

The walk starts at every discovered route and at every file's module scope. It adds a `calls` fact for each call in a body it could follow, until the set stops growing. A function two routes both reach gets one summary, and so does one that a route and a module both reach.

A job that a scheduler runs has no route at all: its entry file opens a pool and does its work while the module loads. So the walk also starts at module scope, with the file's `module-init` summary as the caller, and the module's calls go on that summary the way a route's calls go on the route's. A call counts when it is written in the module's own statements, including one under `if __name__ == "__main__":` or inside a module-level `try` or `for`, and one written as an argument (`asyncio.run(main())`) or as a variable's initializer (`pool = make_pool(settings)`). The walk stops at a function or lambda body, which runs only when something calls it. It also stops at a class body. Python runs a class body while the module loads, so a call written directly in a class body is left off the `module-init` summary. A decorator applied to a definition does not count as a call the module makes.

The walk records a call it could not follow once per callee, on the summary of the body the call is in, as an `unfollowedCall` gap with the reason. It skips the gap when nothing could have done better with the call: a call to a parameter that some caller passes a function by name into, or a call into a package that is not in the run.

The walk follows a callee only through a binding that records where it came from. The binder's scopes settle a name written in the file, and the import resolver settles a name imported from another file in the run.

| Written as | Followed to |
| --- | --- |
| `helper()` with `def helper` in the file | that definition |
| `helper()` with `from pkg.mod import helper` | `helper` in `pkg/mod.py` |
| `mod.helper()` with `import pkg.mod` or `from pkg import mod` | `helper` in `pkg/mod.py`, whether or not `pkg` has an `__init__.py` |
| `run = helper` then `run()`, written straight in a body | `helper`, one alias hop |
| `Handlers.on_get()` with `on_get = helper` in the class body | `helper` |
| `self.method()` or `cls.method()` inside a method | the method on the enclosing class |
| `Service().run()`, or `svc = Service()` then `svc.run()` | `run` on `Service` |
| `svc[key]` or `self[key]`, on an instance of a class with a `__getitem__` of its own or of a base in the run | that `__getitem__` |
| `Service()` | `Service.__init__` |
| `helper()` with `from pkg.mod import *` and one module defining it | that definition |
| a call written as an argument, or as the receiver of a chain | followed like any other, in the order it finishes |
| a call inside a lambda | the enclosing function's call |
| `inner()` with `def inner` nested in the body | `inner`, which gets a summary of its own with the calls its body makes |
| `register(build_index)`, where `register(handler)` calls `handler()` | `build_index`, followed from wherever a caller in the run named it, through the parameter `register`'s own body calls |

A subscript is a call only when it runs a method of the project, and then the effect's callee is `svc.__getitem__`, with the key as its argument. On a dict, a library's object or a value suss knows nothing about, `svc[key]` takes an entry out, and the body makes no call. `Service[key]`, on the class itself, runs `__class_getitem__` or a method of the metaclass, so it doesn't link to the `__getitem__` that instances have. The walk doesn't follow the `__setitem__` of a write or the `__delitem__` of a `del` yet. `subscriptCalls.ts` decides all this for the effects and the walk together. In a project that doesn't write a `__getitem__` anywhere, it finds that out with one lookup and never asks the rules about a subscript.

A function passed by name into a call is followed one hop further than the call itself. `register(build_index)` records where `build_index` is declared, keyed to its position among `register`'s arguments. `register`'s own body calling `handler()` records which of its parameters that call goes through. A reader asking what calls `build_index` finds `register`, and what `register` reaches includes `build_index`, even though the join crosses two separate calls. Only a bare name counts. A lambda written inline and a variable bound to a function are both out of scope, the same as a callee written either way.

Where the walk stops, and the reason the gap gives:

| Written as | Reason |
| --- | --- |
| a call on a parameter, `callback()`, that some caller in the run passes a function by name into | followed through the join above (no gap) |
| a call on a parameter, `callback()`, that no caller in the run passes a function by name into | the caller supplies it, and nothing named what it passed |
| a name a `for`, `with`, `except ... as`, walrus, or lambda parameter rebinds | the value could not be settled |
| a name assigned inside an `if`, `try`, or `with` block, or by unpacking | the value could not be settled |
| `from a import *` and `from b import *` when both define the name | more than one possible source |
| an import that resolves under two roots | more than one possible source |
| `self.deny()` in a class with no bases that does not define `deny`, assign `self.deny`, or define `__getattr__` | made on self in a mixin, so the class that mixes it in supplies it |
| a call into a package whose source is not in the run | outside the run (no gap) |
| a value's attribute, `order.save()`, or a call on a call's result | no declaration to follow (no gap) |

A gap whose call has its result used everywhere the body makes it, assigned, compared, tested, passed, or read an attribute off, gets `usedAsValue`. `user = self.current_user()` hands a value back to the dependency, so the checker still counts a dependency that makes the call as read. A call written as a statement or returned does not count, since that is where a function can hand back a response.

When one callee spelling resolves to two definitions in one body, for example `load()` under a class body that imports its own `load`, the call is placed on neither.

A bare name that nothing declares is left unplaced, and the link step then looks for a summary of that name in the caller's own file. A method call that nothing declares, `order.save()`, is placed at its own call instead, so it links to nothing. A module function called `save` in the same file is never what a method call runs.

Not followed yet: a method inherited from a base class, a callable stored in a dict or a list, a decorator's own body, and an attribute set on `self` in `__init__` and called elsewhere. A function written in a parameter default such as `Depends(get_db)` is not a call the route makes. It runs around the route, and the next section describes how the adapter reads it.

A summary's `identity.id` is the file relative to the project root plus the export path (`app/store.py::read_orders`, `app/models.py::Orders.total`), and `summary` on an effect is that id. When two summaries would share an id, their boundary tells them apart, and then their line.

## What runs around a route

Code outside a route's body can also respond for the route. A FastAPI dependency that raises 401, a middleware that returns 429, and an exception handler that turns a `ValueError` into a 500 all respond for the route without appearing in it. Each of those gets its own summary. The route lists them under `metadata.wrappers.applied` in the order they run, and the extractor composes their transitions into the route's, setting `wrappers.from` on each transition a wrapper contributed. The extractor's README describes how that composition works. The adapter's part is reading the registrations, as follows.

A pack declares each way its library attaches something around a route, in `wrappers` on a discovery pattern. There are two forms:

| Form | Reads | Example |
| --- | --- | --- |
| `dependency` | a function handed to a call the `handedTo` callbacks chain takes, inside a `keyword` list on the app or router construction, on a mount call or on the route decorator, or in a parameter default | `Depends(require_caller)` |
| `decoratedWrapper` | a function decorated with `attribute` on the app or router object | `@app.middleware("http")`, `@app.exception_handler(ValueError)`, `@app.before_request` |

Each form declares which constructions register it and how far the registration reaches. A registrar says which calls return it with `made`, an origin such as `FastAPI` constructed from `fastapi`, and `covers` says which routes a registration on it reaches:

| `covers` | Reaches | Example |
| --- | --- | --- |
| `everyRoute` | every route the pack discovers | `@app.middleware("http")` |
| `ownRoutes` | the routes decorated on that same object | `APIRouter(dependencies=[...])` |
| `rootRoutes` | the routes served from that object, and not those of another app in the run | `@app.exception_handler(Missing)`, `@api.errorhandler(Missing)` |
| `mountedRootRoutes` | every route of each root the object is mounted on | `@ns.errorhandler(Missing)` in flask-restx, which runs for the API's other namespaces too |

Objects are told apart by where they were constructed. The route table says which object a route is decorated on and which roots its routes are served from. When only some of those roots have the handler, or the table can't say and the run has more than one root, the handler's reference sets `mayNotRun` and its responses have low confidence.

The registrations are read through the module ops. A construction's `dependencies` list is read on each name the module binds at its top level to a registrar's construction. A decorated wrapper is found by `@suss/recognize`'s `decorated` discovery member, which reads every decorated function in the file and the construction its decorator is called on. A list's `Depends(x)` is read through the pack's callbacks chain, which takes the call only when its callee comes from the library, and gives the argument it hands over. A parameter's default and annotation state no call facts, so `Depends(x)` there is read as written, matching a callee imported from the pack's modules and reading its argument or, when `Depends()` takes none, the parameter's annotated type. When the dependency resolves to a project function or a project class `__init__`, it becomes a wrapper unit. When it is a model in the pack's `models` or an entry in `checkedDependencies`, its validation is read by `requestValidation.ts` and it adds no wrapper. Any other dependency, such as a callable instance or a helper from another package, is recorded on the route as an unread dependency so the summary notes what is missing and findings that assume no other status stay at low confidence.

A decorated wrapper is read only on a name the file binds to a construction the file writes itself. `@app.middleware` on an app imported from another module, or on an app handed to a function as a parameter, registers nothing yet.

A router's routes also get what is registered above it on the way to the app: the `dependencies` an `include_router` call lists, and those of each router it is mounted onto. The route table says where each router is mounted. When a router on the way is mounted more than once, a request through one mount does not run the other mount's dependencies, so the route gets none of the registrations above that router.

How the adapter reads a wrapper's body depends on the form:

- A `dependency` runs to completion before the handler. Each `raise` of a response status is a response of its own, and every `return` passes control on to the route.
- A `decoratedWrapper` with `continuationParam` (FastAPI middleware) passes control on at the statement that calls that parameter, and anything after the call is not read. A `return` that does not call it responds on its own.
- A `decoratedWrapper` with `returnedValueResponds` (Flask's `before_request`) responds with whatever it returns, and passes control on only where it returns nothing.
- A `decoratedWrapper` with `throwParam` (an exception handler) runs only for a request that raised. Its responses are added beside each of the route's paths that end in a `raise`, where the handler catches what that path raises. A raised `HTTPException` or `abort` has a status of its own, which it is sent with unless a handler registered for its class or a class above it catches it, as `@app.exception_handler(StarletteHTTPException)` catches FastAPI's `HTTPException`. A handler that sends `exc.status_code`, an attribute of the exception it was handed, sends each raise's own status: the pack says with `statusAttribute` which attribute a library class keeps its status in. A `return None`, a bare `return`, or running off the end sends nothing of the handler's own, so each passes control on instead of responding. Starlette sends nothing for it, and Flask fails the request.

An exception handler's form says, with `catchesArgument`, which decorator argument lists the classes it is registered for, as `@app.exception_handler(Missing)` does. The reference to the handler lists them under `catches`, so the handler catches a raise of one of those classes or a subclass. A handler registered without an argument catches any exception.

A status can be written there instead, as in `@app.exception_handler(404)`. The form's `statusHandlers` says which class of errors such a handler gets, and the reference records the status as `catchesStatus`, to be compared with the one the raise sets. The library tries these handlers before those for a class. A few statuses mean something else, which the form lists in `forClasses`: 500 registers a handler for `Exception` in Starlette, and for whatever no other handler takes in Flask.

A registrar with `picksNearestClass` hands an exception to the handler for the class nearest it in its ancestry, as Starlette and Flask do, and the reference sets `picksNearestClass`. flask-restx's `Api` and `Namespace` try their handlers in the order they were registered, so theirs leave it out. A namespace's handler takes the place of one the API has for the same class.

The library responds to some exceptions itself, and a pack lists those in `handledByLibrary`, by their paths in `libraryExceptions`. FastAPI's own handler gets an `HTTPException` or a `RequestValidationError` unless the app registers one for that class or for a class nearer the one raised, so the app's handler for `Exception` never sees them. An `Api` responds to an HTTP error that none of its handlers lists. The extractor's DESIGN.md says how the two are ordered. `validationFailureRaises` is the class behind the status in `validationFailureStatus`, so a handler for it replaces the 422.

Two more fields on a registrar say when a handler doesn't run. `mayNotRun` is the reason for one that depends on a setting of the app: flask-restx hands an error to the Flask app's handlers only with `PROPAGATE_EXCEPTIONS`, `TESTING` or `DEBUG` on. `needsClass` is for an object whose handlers never run when they're registered for no class, as on a `Namespace`.

A raise whose class has a parent the run didn't read may reach a handler for one of Python's own classes, or for a class of the same library as that parent. This is the gem assumption the Ruby adapter states, extended: a library's class inherits from Python's classes and from its own library's, never from the project's or another library's. A library is the top module of a class's path, `werkzeug` for `werkzeug.exceptions.BadRequest`, so werkzeug's `BadRequestKeyError`, which is under both `BadRequest` and `KeyError`, fits it. The rule widens toward the same root: `google.cloud.bigquery` and `google.api_core` count as one library, `google`. An `except KeyError` around a call that may raise a werkzeug class the pack doesn't list may catch it, and an `except requests.RequestException` around the same call doesn't. When the run can't place a parent at all, as for a base built by a call, any handler for a class outside the project may catch the raise.

A status call whose pack sets `raisesOnlyListed` raises no class but its `raisedClass`, the classes `libraryExceptions` lists below it, and the classes in `besides`. Werkzeug's `abort` raises the class it has for the status, and the flask-restx pack says so. For `abort(code)`, where the adapter can't tell the status, the raise is one of those classes. A handler for `HTTPException` surely catches it, one for `NotFound` may, and one for `ValueError`, `KeyError` or a project class doesn't. Two cases fall outside this. Werkzeug raises `LookupError` for a status it has no class for, which is a bug in the app, and the pack leaves it out of `besides`. An app can also add its own classes to the aborter's mapping.

A handler can also be registered without the decorator. The form's `registeringCalls` lists the registrar's methods that take a function, as `app.add_exception_handler(NotFound, handler)` and Flask's `app.register_error_handler(NotFound, handler)` do, with where each takes the function and the class. `registeringKeyword` is the keyword on the registrar's construction whose dictionary maps each class to its handler, as in `FastAPI(exception_handlers={NotFound: handler})`. Either registers the function the same as the decorator would, on an app the file builds, and that includes an app built inside a factory function. The handler has to be a function the module defines or imports by name. A Flask blueprint's `@bp.app_errorhandler(NotFound)` registers on the app, so the flask-restx pack declares it as its own form with the blueprint as a registrar that covers every route.

The class a `raise` raises is read where the run can place it: a class the project defines, by its own name, with what it inherits from read off its `class` statement, one of Python's own exception classes, or one a pack lists. A helper's raise of such a class reaches a route whose exception handler is registered for it, and the route gets that handler's status. A project subclass of a class the pack declares as a status call, such as FastAPI's `HTTPException`, is read as that call. The status is followed up through each `__init__` that passes it to `super().__init__`: a number written there is the status, and a parameter is read off the raise, or off the parameter's default when the raise leaves it out. When no class on the way defines `__init__`, the raise passes the status straight to the library's class.

```python
class Missing(HTTPException):
    def __init__(self, detail):
        super().__init__(status_code=404, detail=detail)


class AppError(HTTPException):
    def __init__(self, status_code, detail="error"):
        super().__init__(status_code=status_code, detail=detail)


class Gone(HTTPException):
    pass


raise Missing("no order")         # 404
raise AppError(409, "conflict")   # 409
raise Gone(410)                   # 410
```

A raise of what an `except` caught raises a class the clause lists, or any class under it. `raise e`, `raise e from cause`, `raise e.with_traceback(tb)` and `raise type(e)("why")` after `except (KeyError, AppError) as e` end their path once for `KeyError` and once for `AppError`, and each throw sets `mayBeSubclass`. The value is `"read"` for a project class, which no library the run didn't read subclasses, and `"any"` for one of Python's own classes or a library's. A handler for a class whose parents the run didn't read may catch the raise of a library's class only when that parent comes from the same library. The facts follow `e` to a raise after the clause, such as `error = e` and later `raise error`. When the clause writes `e` again, as in `e = Wrapped(e)`, the raise keeps the reading it had before, with no class read from the clause. A handler registered for `Conflict(AppError)` may catch the raise of `AppError`, and the status it sends gets `catchUncertain`.

Wrappers run in the order the library runs them: middleware first, then dependencies from the app, the mounts and routers outermost first, and the route, then exception handlers over whatever raised. Two registrations of the same function are one wrapper, apart from an exception handler registered for a different class each time.

Starlette's error handling runs inside the middleware, so an `HTTPException` raised in `@app.middleware("http")` isn't sent with its own status. The server sends 500, or the response of a handler for `Exception`, which Starlette calls around the middleware. The middleware's form says so with `outsideErrorHandlers`, which lists the classes whose handlers still get the error, and the reference passes it on.

A pack that sets `validationFailureStatus` says the library refuses a request itself when a declared input doesn't validate. `requestValidation.ts` decides whether that can happen, from the route's own inputs and those of every dependency it runs, however deep. An input can be refused when it's part of a body, when it's required and isn't in the path, when its type takes less than any text, or when a keyword in the pack's `requestChecks` constrains it. The first such input settles it. When none can be refused and suss couldn't read what one of them accepts, or which inputs a dependency takes, the response has low confidence with that reason.

A decorator can turn on a check the library runs before it calls the function, as `@api.expect(order, validate=True)` does in flask-restx. A pack lists those in `checkingDecorators`. The outermost one decides, because each replaces what the one under it said. The route gets the check when the decorator's own keyword is true and an argument was made by one of the pack's `checks`. It has none for an argument made by one of its `documents`. For anything else the response has low confidence, with the argument or the setting as the reason. The library raises to refuse the request, so the response has the class of the exception and an error handler can replace it.

A decorator written on the route's function below the one that registers it wraps the function the library calls, so it runs inside everything registered on the way, and the route lists it there, outermost first:

```python
@app.get("/admin")
@limiter.limit("5/minute")    # a library's: slowapi
@require_admin                 # the project's own
async def admin(token: str): ...
```

A decorator the packs read, such as the route's own or a namespace's `@ns.doc`, is left out, and so is one written above the route's, which wraps the function after the library has it. A library's decorator has no body in the run. The route lists it under its module, `slowapi`, and its name as written, `limiter.limit`, and no summary goes by that name, so the checker treats it as a wrapper it did not read. A project's own decorator that defines a closure and returns it, `def wrapper(*args, **kwargs)` then `return wrapper`, gets that closure as a unit named after the call, `require_admin(fn)`, when the closure returns what calling the decorator's parameter returns, `return fn(*args, **kwargs)`. The closure hands on there, so what it raises or returns before that call is composed into the route. A closure that keeps going after the call, `result = fn(...)` and then more code, can change what the route sends in ways the run does not follow. It goes by the same name with no summary behind it, and so does a project decorator written any other way.

Not read yet:

- `add_middleware(SomeClass)`. A middleware given as a class is missed.
- `Depends(SomeClass(...))`, a dependency given as a callable instance rather than a function's name. Its body is not followed yet; the route records an unread dependency note instead.
- A dependency's own dependencies. `Depends(f)` where `f` takes `g: str = Depends(g)` reads `f` only.
- A parameter default that refers to something other than a function at module scope, such as a method or a variable bound inside a function.
- Flask's `before_request` on a blueprint. A flask-restx route is decorated on a namespace, and the blueprint is where it is mounted, so only the app's hook is read.

## What serves requests beside the routes

`suss check` reports a call to a path no route serves only when the framework pack that read the service's routes states what else serves requests there. A pack states it under `servedBeside`, and the adapter writes what it read on every route the pack recognized, as `metadata.servedBeside`. Each entry is a path, or no path when the entry may serve any path, and the methods it serves, or none for every method.

The pack lists the objects the framework serves requests through, under `servers`. Each says which construction makes it, with `made`, and where a path a call on it states is served:

- `asWritten`, for the app. A path the call states is served as written.
- `underPrefix`, for a router, a blueprint, an `Api` or a `Namespace`. The reading does not put the prefix together, so a call on one may serve any path. A server with `servedWhereRegistered`, a Flask blueprint, is served under each path the app's `register_blueprint` puts it at, when the reading finds every registration and each path reads.

What each server serves:

| Part | Read from | Example |
| --- | --- | --- |
| `builtIn` | a keyword of the construction, the path when it is left out, nothing for `None`, `False` or an empty string | FastAPI's `docs_url`, `/docs`; flask-restx's `doc`, under every prefix of the pack's routes, or at any path with its end when the `Api` has a prefix that did not read |
| `staticFolder` | the folder keyword and the path keyword of the construction | Flask's `static_folder` and `static_url_path`, served at `/static` |
| `unreadKeywords` | a keyword that hands the construction routes the pack does not read | `FastAPI(routes=[...])` |
| `route` call | a route added by a call, at its path, for the methods it lists | `app.add_api_route("/health", f)`, `@app.route("/health")` |
| `mount` call | everything under the path the mount states, or the one the mounted value's construction states | `app.mount("/static", StaticFiles(...))`, `app.register_blueprint(bp)` |
| `middleware` call | every path, unless the class is one the library ships that serves nothing of its own | `app.add_middleware(MetricsMiddleware)` |
| `errorHandler` call | every path, when it may be registered for the library's not-found error | `app.add_exception_handler(404, f)` |

`otherMethods` says which methods get a response at a route's path without being listed there, and in which versions of the library. Flask adds HEAD to a GET route and responds to OPTIONS itself, so flask-restx states both. FastAPI sends a 405 for each, so its pack leaves `otherMethods` out. A route added with Starlette's `add_route` does serve HEAD with GET, which that call's own `headOnGet` says.

A mount whose value the pack's route table reads as the carrier of a root, the blueprint a flask-restx `Api` is built on, adds nothing, since the table puts the root's routes under the same path.

Two parts come from the run rather than the pack. A mount the route table could not follow, such as `include_router` of a router a library builds, serves everything under the path it is mounted at, or any path when that did not read. And a middleware, a `before_request` hook or an error handler registered on the app by a decorator runs whether or not a route matches, so one that responds itself with anything but a 4xx or 5xx status it states may serve any path. So may a middleware that sends something other than what its continuation returned, such as a page in place of a 404, since its unit stops reading at the call.

A route the table declares that no summary has is listed as `unread`, at its path or at any path. A decorated route whose path did not read has a summary, and that summary says which paths it may be at, so it is not listed here again.

Not read yet:

- A library call handed the app, such as `Instrumentator().expose(app)`, which may add routes of its own.
- A route added on `app.router` or appended to `app.routes`, and a mount on `app.router`.
- A WSGI or ASGI wrapper around the app, such as `DispatcherMiddleware` or `app.wsgi_app = ...`.
- A blueprint's `before_app_request` hook, which runs for every request to the app.
- `FastAPI(middleware=[Middleware(CORSMiddleware)])` reads as any path, where `add_middleware(CORSMiddleware)` reads as `OPTIONS` only.

## Background jobs

A pack with `jobQueues` says which of its library's decorators make a function a task and which methods enqueue one. The Celery pack is the one that does:

```ts
jobQueues: [
  {
    messageBus: "celery",
    module: "celery",
    taskDecorators: ["task", "shared_task"],
    nameKeyword: "name",
    queueKeyword: "queue",
    defaultName: "modulePath",
    enqueueMethods: [{ method: "delay", arguments: { type: "spread" } }, ...],
    sendByName: [{ method: "send_task", name: { argument: 0, keyword: "name" }, ... }],
    apps: ["Celery", "current_app"],
  },
]
```

A decorator counts when it classifies the way a route's does: `@shared_task` imported from `celery`, or `@app.task` on an object the rules say `Celery(...)` built, in whichever module that happened. A project function that wraps the decorator and passes its parameters through counts as well. The function becomes a `consumer` unit, read the way a reached function is, and the call walk starts from it as it does from a route.

`declaredTask` is the one place a task's name comes from. The consumer asks it about the function it is building, and an enqueue asks it about the function its receiver resolved to, so the two cannot disagree. The name is the decorator's `name=` when one is written and the evaluator settles it, and the pack's default otherwise. Celery's default is the dotted module path and the function's name. `dottedModuleOf` reads the module path from the file and the run's roots: the deepest root the file is under gives the name, and the name has to import that same file again. When it does not, or when the evaluator cannot settle a `name=`, the task's consumer is bound without a channel, and every enqueue of it is a send without one.

An enqueue is a call to one of `enqueueMethods` whose receiver the rules settle on one function, asked the way a callee is. What it records depends on the receiver:

| The receiver is | What is recorded |
| --- | --- |
| one function with a task decorator | a `message-send` to the task's name, with no queue in front |
| one function with no task decorator | nothing |
| a value built by a call into another library, such as a `multiprocessing` pool | nothing |
| a parameter, a name bound inside an `if` or `try`, or anything else the rules do not settle | a `message-send` with no channel |

A send with no channel on a job queue gets an `unsettledJob` gap from the extractor, the same in every language, and the walk does not record a stop of its own for the call. A call to one of `sendByName` counts when its receiver is the app, built by one of `apps` or imported as one of them, and its channel is the name argument as the evaluator settles it.

An enqueue at module level is left out, since no unit's body contains it.

## Tests a PRD scenario can list

A pack with `tests` turns each test its runner collects into a `test` unit, so a PRD scenario can list it under `coveredBy`. The pytest pack is the one that does. Each entry's `cases` is a `testCases` match that `@suss/recognize` reads through the module ops: a module function whose name matches `functions.pattern`, or a method whose name matches `classes.methods.pattern` on a class pytest collects, one whose name matches `classes.named` or that extends a `classes.inherits` base directly or through a project class. A class written inside a collected class is collected the same way. The recognize package's DESIGN.md says how each is read. The unit is named by its classes and then its own name, joined with ` > `, so `tests/test_orders.py::TestCancel::test_twice` in a PRD matches the unit `TestCancel > test_twice` in `tests/test_orders.py`. With `files.listed` set, only the tests in those files become units.

The module's own functions and classes are the ones it declares at its top level, so two `def`s with one name are one test, the last, as pytest collects it, and a `def` under an `if` at the top of the module is a test too. A function or class the module imports is not one of its tests.

A test unit has no boundary binding. Its body is read the way a reached function's is, and it seeds the walk the way a route does, so a question about what the test reaches is answered from the summaries.

pytest calls things the test's body never writes, and the walk has to follow them too. The test index reports them to the walk as implied calls, recorded on the unit as invocations in front of its own and followed like any other call:

- Each parameter a test or a fixture takes asks for a fixture by that name, other than `reservedParameters`. The fixture is looked for on each class around the requester, then in the requester's module, then in each `sharedFixtureFiles` file from the module's directory up to the root. A fixture a module imports counts under the name its decorator gives it, the way pytest registers it. A fixture that asks for its own name gets the next one out.
- Each `autouse` fixture in scope runs before every test.
- Each fixture a `usesFixtureMarkers` marker lists runs before the test, whether the marker is on the test, on a class around it, or in the list the `cases.skips.decorators.variable` assignment gives. The reader in `@suss/recognize` hands back those markers for each case, and the names are read through the evaluator and looked up the same way a parameter's are.
- The setup functions in `cases.before` run next, in the order `caseRuns` in `@suss/recognize` gives them. The module's `before.module.always` functions run before every test in it, and its `forFunctions` functions before each test written as a function. Each class around the test, from the outermost in, runs its `before.methods.byAncestry` methods when it extends a `classes.inherits` base and its `byName` methods otherwise. A method the class does not declare is looked for on the project classes it extends.

`metadata.test.skipped` is set when a decorator from one of `cases.skips.decorators.origins` is on the test or a class around it, or in the variable's assignment in its module or class, as the reader in `@suss/recognize` reads them. A marker applied with a condition counts as skipping, since whether the condition is true is known only when the tests run.

A fixture is a function under one of `fixtureDecorators`, read with the file's other decorators through `ModuleOps.decorated()`, and its name and autouse come from the decorator's `fixtureNameKeyword` and `autouseKeyword`. A file whose text never writes a decorator's last name, `fixture`, has none, and its decorators are not listed.

`metadata.test.mocks` lists every patcher written on the test or its classes as a decorator, in its body, and in each fixture and `setUp` it runs through. The decorators come from `ModuleOps.decorated()`, and each call is read by `mockRead` in `@suss/recognize` against `cases.mocks`, the first rule whose argument the call writes as a string saying what it replaces. A patcher called with a dotted string is followed to the project file that defines the thing at that path, through the imports of the module at the front of the path, so `patch("app.checkout.cancel_order")` records `app/orders.py` and `cancel_order` when `app.checkout` imports it from there. That is the function the checker then refuses to count a path through. A patcher called with an object and a member name records the file the object's module or class is defined in. A path outside the project is recorded as written. A rule's `by.handed` patchers are the ones a fixture hands the test, such as `mocker.patch`, and count only in a function that takes that fixture.

Not read yet:

- A fixture reached through `request.getfixturevalue(name)`, or a `usefixtures` marker applied in a configuration file.
- A test a plugin collects, or a `python_files`, `python_classes` or `python_functions` setting in the project's pytest configuration.
- A fixture or a setup method on a base class that lives in a package outside the run.
- A patcher's `new=` value. The mock is recorded whatever replaces the target.

## What a run after an edit replays

A run with a cache writes a record for every file beside the summaries: the units the file's discovery found, each with its summary; the wrappers its routes registered, in order; the file's load-time unit; and what the walk found for each function written in the file, with each reached function's summary. Every record also says what its work depended on, as the DESIGN.md of `@suss/resolution` describes under "What a piece of work depended on". A run after an edit parses every file and emits every fact again, then replays each record whose dependencies did not change and does the rest again. The output is the same, byte for byte, as a run without the cache.

The record also has the write behind each read of a name that the file writes more than once. A run after an edit takes those from the record of every file that didn't change, so it makes the bodies of the changed files only.

A route registers the wrappers it depends on as it is discovered, and the wrapper index builds a unit for each one the first time. A replayed file registers the same wrappers again at the same point, so the wrapper units come out in the same order as before. The wrapper units themselves are built again every run. The walk replays a function's stored scan at the same place in the same round, so the summaries come out in the order a run without the cache writes them.

The indexes the run builds over every file are built again each time, and each lookup a record made in one is repeated and compared: what a route table says a decorator declares, by pattern and the decorator's call; what the app and each router registered around their routes; which method names a storage chain may start from; and which parameters end up naming an environment variable. A mount added in `main.py` changes the prefix a route in another file gets, and the route's file is discovered again because its lookup comes back different.

Python has no binding by name across the whole run like Ruby's constants. A name resolves inside its own module or through an explicit import, and each `imports` row says which file the module is. So a definition added to one file reaches only the work that asked about a key in that file, and that work is checked on the key. What remains are the indexes above, which are compared, and a wildcard import, whose module is read as a whole file and charged as one.

The value evaluator remembers what it computed for the rest of the run, and a remembered value asks no questions. A recording run starts each piece of work with nothing remembered, so every question a piece of work depends on is charged to it. The lookup of where an imported name is defined keeps its answers too, and asks its question again on every lookup so whoever looks is charged.

A run where an under-question was given up on its budget writes no records, since such an answer depends on how much the run asked before it.

A file added or removed since the stored run is handled the way the resolution DESIGN.md describes under "What a piece of work depended on". Two lookups depend on which files exist without going through a fact, so the adapter records them. The walk records where a dotted module name led from a file, such as `tasks.cleanup` through a package whose `__init__.py` says nothing about `cleanup`, and a later run resolves the name again. A test records each shared fixture file it looked for and did not find, so a `conftest.py` added above it brings its fixtures in.

## What a file imports from the project

Every summary has `metadata.moduleImports`: the project files that its own file's imports resolved to, relative to the workspace root and sorted. `from shop import orders` counts `shop/orders.py` when that file exists, beside the package's `__init__.py`, because Python loads the submodule when the package does not bind `orders` itself. The adapter does not check whether the package binds it. A file whose imports all resolve outside the project gets an empty list instead of a missing field. That way a Lambda handler that imports only the standard library still shows the checker that its closure is the handler module alone. A checker rebuilds the import graph from that field to work out which modules a template's handler entry loads. The entry `app.handler` under `CodeUri: src/` matches `src/app.py`, and a dotted module such as `shop.app.handler` matches `src/shop/app.py`.

## What a star import brings in

The last binding of a name wins, whether it is a star, an import, a definition or an assignment.

```python
from fast import *          # brings in parse and load
from slow import *          # brings in load, so this load wins

def parse(): ...            # this parse wins
```

`starImports.ts` states which names each star loses, as `exportsOver`. It reads the module from its last statement to its first:

| What comes later | Which one another file gets |
|---|---|
| a definition, an import, an assignment or a `del` that always runs | the later one |
| a star that always brings the name in | the star's, over the module's own too |
| either of those inside an `if`, a `try`, a loop, a `match` or a `with` | both, since it may not run |

A star brings in the names its module's `__all__` lists, or without one, each name with no leading underscore. The adapter reads `__all__` from lists and tuples of strings, `+=`, `.append` and `.extend`. When it's built another way, the star leaves nothing out and never wins over an earlier name.

A name read inside the same file goes to the file's own definition, even when a later star replaces it. A named import inside a `try` or an `if` states no facts, so another file can't get a name through it.

## Where an absolute import is looked for

The adapter looks for `import orders.routes` under each root: the project directory first, then the source directories the project declares. `sourceRoots.ts` reads those from `pyproject.toml` (setuptools `package-dir` and `packages.find`, hatch `packages`, poetry `packages`). Installing the project is what puts them on `sys.path`, and suss does not install anything. When nothing is declared, `src/` is a root if it contains a package and is not a package itself. `extractPythonProject` and `PythonWhySession` both work out the roots from the project directory, so a library caller gets the same roots as the CLI. `roots` overrides them, and `additionalRoots` adds roots the directory does not show, such as a checked-out submodule.

When two roots both have a file for an import, `moduleResolver.ts` abstains instead of choosing, because the order of `sys.path` is known only at run time. So adding a root never picks the wrong module. At worst it turns a resolved import into an ambiguous one.

A `pyproject.toml` that does not parse comes back in `unreadManifests` with a one-line reason, and the `src/` fallback still applies.
