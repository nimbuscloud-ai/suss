---
title: Read Python or Ruby
description: Point suss at a FastAPI, flask-restx, Rails or graphql-ruby project and get the same summaries a TypeScript project gives. Both sides compare in one run.
---

# Read Python or Ruby

Point `suss extract` at the directory instead of a tsconfig, and pass the packs for the frameworks the project uses.

::: code-group

```bash [Python]
npx @suss/cli extract --dir services/shop -f fastapi -o summaries/shop.json
npx @suss/cli inspect summaries/shop.json
```

```bash [Ruby]
npx @suss/cli extract --dir services/accounts -f rails -f activerecord=suss.activerecord.json -o summaries/accounts.json
npx @suss/cli inspect summaries/accounts.json
```

:::

The summaries are the same format a TypeScript run writes. `check` compares a Python handler against a TypeScript client in one pass.

Neither adapter needs an installed interpreter, a virtualenv or a bundle. Both parse with tree-sitter compiled to WASM, which ships inside the CLI.

## Pack detection

```bash
npx @suss/cli init services/shop --plain
```

`init` reads the project's dependency manifest:

| Language | What `init` reads |
|---|---|
| Python | `requirements.txt` and the other requirements files beside it, `pyproject.toml` (the standard table and Poetry's two), `Pipfile`, `setup.cfg`, and a literal `install_requires` list in `setup.py` |
| Ruby | `Gemfile.lock` |

Over this repo's `fixtures/python-webapp`:

```
✓ Found 2 things to read in /home/you/suss/fixtures/python-webapp

  Your code
    fastapi          fastapi in requirements.txt
    flask-restx      flask-restx in requirements.txt

1. Install suss

   npm install --save-dev @suss/cli

2. Read each side into one folder

   suss extract --lang python -f fastapi -f flask-restx -o summaries/code.json
```

`init` prints a line for each place it looked and couldn't read.

A `setup.py` that computes its dependency list, a conda environment file, or a `Gemfile` without a lock file beside it each get one of those lines. suss can't suggest a pack for a library that only appears there.

## Packs by language

The [pack catalog](/packs/catalog) lists every pack and what it reads. In short:

| suss reads | In Python | In Ruby |
|---|---|---|
| Routes | `fastapi`, `flask-restx` | Rails controller actions with `rails` |
| GraphQL fields | none | `graphql-ruby` |
| Database calls | `sqlalchemy`, `sqlmodel`, `bigquery-python` | `activerecord`, `pg-ruby`, `bigquery-ruby` |
| Outbound HTTP | `requests`, `httpx`, `aiohttp` | `faraday`, `net-http` |
| Jobs and tasks | Celery tasks with `celery` | `activejob`, `sidekiq` |
| Lambda handlers | `aws-lambda-python` | `aws-lambda-ruby` |
| Tests | `pytest` | `rspec` or `minitest`, alongside `factory-bot` or `fabrication` |

A pack for one language can't run alongside a pack for another in the same command. Within one language you can combine them freely: `-f rails -f activerecord=suss.activerecord.json` gives you the controller actions and the tables each one touches.

### Base URLs

A client built with a base URL sends its requests under that base, joined the way the library joins them:

| Library | How it joins a path to the base |
|---|---|
| httpx | Appends the path to `base_url`. |
| aiohttp | Resolves the path against the base, and refuses a base whose path doesn't end in `/`. suss leaves such a base out. |
| Faraday | Resolves the path the way a browser resolves a link. A path that starts with `/` replaces the base's path. |

## Python

```bash
npx @suss/cli extract --dir fixtures/python-fastapi -f fastapi -o summaries/shop.json
npx @suss/cli inspect summaries/shop.json
```

```
shop/main.py
├─ GET /health  (fastapi handler | line 24)
│      -> 200 HealthStatus
│
├─ POST /orders  (fastapi handler | line 29)
│      -> 201
│
└─ GET ?  (fastapi handler | line 34)

       !! The path in this route's decorator is not a string literal, so the binding has no path and doesn't pair with anything

shop/routers/admin.py
└─ GET ?  (fastapi handler | line 13)

       !! The router this route is declared on is mounted with a prefix that is not a string literal, so the binding has no path and doesn't pair with anything

shop/routers/items.py
├─ current_user  (line 24)
│      -> delegate -> unknown
│
├─ GET /api/items/{item_id}  (fastapi handler | line 32 | confidence: low)
│      if  request input fails validation
│        -> 422
│      else
│        -> 200 ItemResponse
│
├─ POST /api/items  (fastapi handler | line 37 | wrapped by current_user (shop/routers/items.py) | confidence: low)
│      if  request input fails validation
│        -> 422
│      else
│        -> 201 ItemResponse
│
└─ GET /api/items/{item_id}/stock  (fastapi handler | line 42 | confidence: medium)
       if  request input fails validation
         -> 422
       elif  item_id > 10
         -> 404
           + HTTPException
       else
         -> 200 { count }
```

### Reading the FastAPI output

Four things in that output need a word of explanation.

**One path from two prefixes.** suss prints `/api/items/{item_id}` as one path, even though it isn't written out in full in any file. The router declares `prefix="/items"`, and `app.include_router(items_router, prefix="/api")` mounts it under a second prefix.

The pack joins every prefix on the way from the app, through as many routers mounted onto one another as the project writes, whenever each one settles to a string.

**A branch per return.** `read_stock` shows what the adapter does with a body. Each return becomes a branch with its status and the conditions that lead to it, and `raise HTTPException(status_code=404, ...)` becomes the 404.

FastAPI resolves `Depends(current_user)` on `create_item` itself, and the caller never sends it. suss leaves it out of the request.

**The 422.** FastAPI itself returns the `422`. When a route reads a path parameter, a query value or a body and that input fails validation, FastAPI responds before the route's body runs. suss gives that branch, without any effects on it, to every route where an input can fail. `item_id: int` can, because the caller may send text. A route whose only input is `item_id: str` in the path doesn't get one.

The source doesn't say when validation fails. suss can't read the condition, and the route's `confidence` drops to `medium` or `low`.

**The two `GET ?` lines.** These are routes whose path the source doesn't state. One reads its path from settings, and the other is mounted under a prefix that comes from the environment. suss keeps their names, leaves their path empty, and prints why.

A route without a path doesn't pair with anything. A guessed path could pair it with somebody else's handler and report findings against the wrong route.

### Files and import roots

| What | Detail |
|---|---|
| Every `.py` file under the directory | Skips `__pycache__`, `.venv`, `venv`, `node_modules` and `.git`. Name a subset with `--files`. |
| The directory you pointed at, plus each checked-out submodule | These are the roots an absolute import resolves against. That's the closest thing a Python project has to a tsconfig's `paths`. |
| The source directories `pyproject.toml` declares | More roots, from setuptools `package-dir` and `packages.find`, hatch `packages`, and poetry `packages`. See [Import roots](#import-roots). |
| The packs | Decorator names come only from the packs. The rest of the adapter doesn't contain any. |

suss works out that a directory is Python from a `pyproject.toml`, a requirements file, `setup.py` or `Pipfile`, and failing those from the `.py` files themselves. The packs you ask for also settle it, and `--lang python` sets it directly.

#### Import roots

A project that doesn't declare source directories and keeps a package under `src/` gets `src/`. `from orders.routes import router` resolves when the package is at `src/orders`. Running from the repository root reads the same routes as running with `--dir src`.

When `pyproject.toml` can't be parsed, the run reports the file with a one-line reason and still tries `src/`.

suss marks a module found under two roots as ambiguous and doesn't resolve it, because only the `sys.path` of a running interpreter decides which one wins.

suss reports a submodule that was never checked out. With `-o` it also writes a note next to the summaries that says the run was incomplete.

### flask-restx

- Each HTTP-verb-named method on a decorated `Resource` class becomes a separate route, the verb from the method name and the path from the decorator's first string argument.
- Werkzeug converters are canonicalized. `/orders/<int:order_id>` comes out as `/orders/{order_id}` with `order_id` as a path parameter.
- A method with a return annotation gets one transition for that type under a 200.
- `@ns.expect(order, validate=True)` gives a method a 400 for a body that doesn't match the model. `validate=True` on the namespace or the `Api`, and `RESTX_VALIDATE` in the app's config, aren't read yet.
- `@ns.marshal_with` isn't read yet.

A route declared on a namespace is served under the namespace's path, and the pack composes the two:

```python
from flask_restx import Namespace

ns = Namespace("orders", path="/orders")

@ns.route("/<int:order_id>")
class OrderDetail:
    def get(self, order_id): ...
```

With `api.add_namespace(ns)` somewhere in the files the run reads, that comes out as `GET /orders/{order_id}`. It's served under the `Api`'s `prefix` and the `url_prefix` of the blueprint it's built from, when those are written.

A namespace that states no `path` is served under its name, so `Namespace("orders")` gives the same path. A `path` on the `add_namespace` call replaces the namespace's own, as it does in flask-restx.

When suss can't read one of these prefixes, the route keeps the rest of its path at low confidence, and the summary gives the reason. When the rest is only parameters, such as `/{order_id}`, or when no `add_namespace` call reaches the namespace, the route has a name and a reason without a path.

The DESIGN.md of `@suss/adapter-python` has a table of what every spelling means at each site.

### FastAPI

- The verb comes from the decorator's attribute name. `@app.post("/orders")` is a POST. `@app.api_route("/orders", methods=["GET", "POST"])` serves each method it lists, and GET when it doesn't list any. The app or router is recognized by construction, `app = FastAPI()` or `router = APIRouter()`, one assignment back from an import of `fastapi`.
- `response_model=` and `status_code=` are taken as what the route declares. With neither written, the return annotation supplies the body. When the body is read and the status isn't written, the status is 200.
- A route on a router composes its path from the `prefix` at each `include_router(...)` call on the way from the app and each router's `prefix`, when every one of them settles on a string.
- A dependency, `Depends(f)` in a `dependencies=[...]` list or a parameter default, a middleware and an exception handler each get a separate summary, and every route they run around lists them. The Python adapter's DESIGN.md says which registrations are read.

Mounted sub-apps aren't read yet.

## Ruby

The rails pack doesn't need any options. `root` defaults to `app` and `routesFile` to `config/routes.rb`.

```bash
npx @suss/cli extract --dir fixtures/ruby-rails -f rails -f activerecord=suss.activerecord.json -o summaries/rails.json
npx @suss/cli inspect summaries/rails.json
```

`suss.activerecord.json` sets which database is behind the connection. ActiveRecord works with several. The pack has to be told which one:

```json
{ "storageSystem": "postgresql" }
```

`suss init` writes the file for you from the development adapter in `config/database.yml`, or the `database.yml.sample` an app checks in instead, and otherwise from the driver gem in `Gemfile.lock`. The sqlalchemy and sqlmodel packs get theirs the same way, from the driver in the Python manifest or the `DATABASE_URL` in an environment file.

```
app/controllers/profiles_controller.rb
├─ GET /profile  (rails handler | line 4 | wrapped by require_login (app/controllers/application_controller.rb), not_found (app/controllers/application_controller.rb) on a throw)
│      from require_login, before the handler
│        if  session[:user_id] == null
│          -> 401
│      from the handler
│        -> 200
│          + app/services/order_service.find_order →
│
│    Reaches:
│      reads postgresql:Order  through OrderService.new.find_order
│
├─ PATCH /profile  (rails handler | line 8 | wrapped by require_login (app/controllers/application_controller.rb), not_found (app/controllers/application_controller.rb) on a throw)
│      from require_login, before the handler
│        if  session[:user_id] == null
│          -> 401
│      from the handler
│        -> 200
│          + app/services/order_service.cancel_order →
│
│    Reaches:
│      writes postgresql:Order  through OrderService.new.cancel_order
│
└─ PUT /profile  (rails handler | line 8 | wrapped by require_login (app/controllers/application_controller.rb), not_found (app/controllers/application_controller.rb) on a throw)
       from require_login, before the handler
         if  session[:user_id] == null
           -> 401
       from the handler
         -> 200
           + app/services/order_service.cancel_order →

     Reaches:
       writes postgresql:Order  through OrderService.new.cancel_order

config/routes.rb
└─ routes  (line 1 | confidence: low)
       -> void

       !! config/routes.rb also declares mount, which this pack does not read; whatever those declarations route is missing from what suss reports
```

### Reading the Rails output

- Every public instance method that a controller extending `ApplicationController` defines directly is one of its actions, and suss takes the method and path from `config/routes.rb`.
- `resource :profile` routes `update` under both PATCH and PUT, as Rails does. The one action serves two routes.
- `before_action` filters come through as wrappers. The summary records that the 401 on every action comes from `require_login`.
- `inspect` prints each filter's tests apart from the action's, in the order a request meets them, because a filter's test is about what the filter reads and doesn't say anything about the action's branches.
- Under `Reaches:`, suss follows the call into the service object and prints the table at the other end, with the chain of calls that leads there.

### The routes file

The pack reads most of the routes grammar:

- `resources` and `resource`, with `only:`, `except:`, `controller:`, `path:` and `module:`
- `param:`, which renames the member segment and the parameter a nested resource gets. `resources :people, param: :slug` serves `/people/{slug}` and nests under `{person_slug}`
- `shallow: true`, which serves the member routes from the top, as Rails does
- `member` and `collection` blocks, and the `on: :member` keyword form
- nested resources to any depth, each nested parameter spelled from its parent's singular, the way ActiveSupport spells it
- `with_options`, and `.each` over a literal list
- `namespace`, and `scope` with a positional path, `path:` or `module:`
- the bare `get`/`post`/`patch`/`put`/`delete` calls, with `to:`, with `controller:` and `action:`, or in the `"path" => "controller#action"` spelling
- `root`, both spellings
- `match` with `via:`, bound to the first verb listed, and `via: :all` as the wildcard method
- `constraints`, walked as if the block weren't there, since it only narrows matching
- `concern` and `concerns`, in both spellings
- `draw(:name)`, read from `config/routes/name.rb` under the scope the draw was written in
- `mount`, for an engine the project keeps in its own tree, which the `engineRoots` option points at
- a gem's block that wraps ordinary routing calls, such as Devise's `devise_scope :user do ... end`, walked like `constraints`

#### Unsupported declarations

When the pack can't read a declaration, it records the gap instead of guessing. The `mount` line above is one of these: the `mount Sidekiq::Web` in the routes file points at a gem's engine outside `engineRoots`, and the gap records which call went unread.

`direct`, the `shallow do ... end` block and a gem routing call like `devise_for` go the same way.

An action the routes file doesn't reach is still discovered, with its calls followed, only without a boundary.

When the routes file is missing altogether, every action named for one of Rails' seven conventional actions is bound at the path Rails' own naming convention gives it, and the run records that it did so.

### graphql-ruby

```bash
npx @suss/cli extract --dir . -f graphql-ruby=suss.graphql-ruby.json -o summaries/schema.json
```

```json
{ "root": "app/graphql" }
```

| Option | Default | What it does |
|---|---|---|
| `root` | required | The directory suss looks under for the class a `mutation:` or `resolver:` reference points at, when the files the run reads don't declare it. It follows Rails' constant-to-path convention. `Mutations::CampaignUpdate` is read from `<root>/mutations/campaign_update.rb`. The layout is up to your project. There's no default, and the pack doesn't read anything without one. A relative path is read against the config file it was written in. |
| `camelize` | `true` | graphql-ruby's schema-wide default for exposing a snake_case symbol camelCased. Set it to `false` when your schema does. A `field` or `argument` call's own `camelize:` still wins for that one name, as it does at runtime. |

#### Fields

A class extending one of graphql-ruby's generated base classes has each `field` call in its body turned into a resolver, named `Campaign.id` from the class's short name with a trailing `Type` stripped. The binding is `graphql-resolver(typeName, fieldName)`. It pairs against a client operation exactly as a NestJS or Apollo resolver summary does.

The adapter follows a class's whole ancestry. You don't have to declare an intermediate base class you wrote, as long as the run reads the file that declares it.

A run over part of a project, such as `--dir app/graphql/types` with the base kept elsewhere, doesn't find the fields of the types below that base.

`field :total, Integer, resolver_method: :count_all` is read from the type's `count_all` method.

#### Mutations

`field :campaign_update, mutation: Mutations::CampaignUpdate` is followed to the class it points at. suss finds that class the way it finds a call's receiver, in whichever file of the run declares it. A mutation kept in an engine or a pack directory is read too.

The class's own `field` and `argument` calls become the payload and the arguments, and the field's summary describes its `resolve` method. An `argument` counts as required unless it declares otherwise.

A `ready?` or `authorized?` hook on the class gets a separate summary. A path through it that raises or returns `false` shows up on the field as an outcome where `resolve` never runs.

#### Unreadable fields

When suss can't read a field in Ruby, it leaves that one field without a contract, the same way it leaves one route without a path in Python. `field :status, status_label_for(:organizer)` is discovered as `Organizer.status` without any declared contract, instead of a contract that claims the type is unknown.

A `mutation:` reference to a class that the run's files don't declare, and that isn't where the convention puts it under `root`, gives you the field without a payload.

### Files

A `Gemfile`, a `Gemfile.lock` or a Rails `config/application.rb` is enough for suss to read a directory as Ruby, and `--lang ruby` states it directly. The walk reads every `.rb` file, skipping `vendor`, `node_modules`, `tmp` and `.git`.

Ruby constants resolve through class and module nesting, and suss doesn't follow `require`. Ruby has no equivalent of Python's import roots.

## Pack configuration

Most packs don't need any options, because everything they match on is something their library defines. When a pack does need to know something about your project, write it to a JSON file and give the file name on the flag:

```bash
npx @suss/cli extract --lang ruby --dir . -f graphql-ruby=suss.graphql-ruby.json
```

A pack that can't work without a value is left out of the run instead of reading half a project. suss prints a line with the option it needs and an example value.

A relative path in an option is read against the config file itself. The same file works whichever directory you run from.

In a config file kept outside the project, write paths as absolute ones. A relative one points at a folder that doesn't exist, and the run reports it as `no-path` in the pack health block and as `packPathMissing` in `check --json`.

A pack config states something about your project. A fact about a package you depend on, such as a module of yours that re-exports a framework, goes in a [dependency stub](/guides/teach-a-dependency) instead.

## Wrapped route decorators {#your-own-wrapper-around-a-route-decorator}

Most services wrap a framework's route decorator or base class in a module they wrote. A [dependency stub](/guides/teach-a-dependency) tells the pack about it.

### In Python

A flask-restx wrapper, imported in every route file instead of flask-restx itself:

```python
# myapp/wrappers/restx.py
from flask_restx import Namespace

api = Namespace("todos")

def route(path):
    return api.route(path)
```

```python
# myapp/routes/todos.py
from myapp.wrappers.restx import route

@route("/todos")
class TodoList:
    def get(self): ...
    def post(self): ...
```

The stub points at that module:

```yaml
# suss/stubs/restx-wrapper.yaml
package: myapp.wrappers.restx
statements:
  - kind: re-exports
    of: flask_restx
```

The pack then accepts a `route` decorator imported from your wrapper alongside one imported from `flask_restx` itself. An aliased import (`from myapp.wrappers.restx import route as api_route`) resolves the same way.

The pack hardcodes only what flask-restx defines. The name of your wrapper comes in through the stub.

`suss infer stub myapp` reads the project's imports and drafts it, one file per wrapper module it finds. The fastapi pack reads the same `re-exports` statement, for a module of yours that re-exports FastAPI's constructors.

### In Ruby

A base class that comes from a gem is the Ruby equivalent:

```yaml
# suss/stubs/acme-graphql.yaml
package: acme-graphql
statements:
  - kind: extends-base
    class: Acme::GraphQL::AuthenticatedObject
    extends: Acme::GraphQL::BaseObject
```

The value of `extends:` picks which pack gets the class. A graphql-ruby root class sends it to graphql-ruby, a Rails root class sends it to rails, and a class in neither list goes to both.

## Environment variables

Both adapters record the config a project reads from the environment, and both follow the read through a helper the project wrote. A Python project with a `setting()` helper:

```python
# shop/config.py
import os

def setting(name, default=None):
    return os.environ.get(name, default)
```

```python
# shop/main.py
@app.get("/health")
def health():
    return {"region": setting("SHOP_REGION"), "tier": setting("SHOP_TIER")}
```

suss reads Ruby the same way, through `ENV["X"]`, `ENV.fetch("X")` and a helper in front of either. `inspect` prints this for the route in each language:

::: code-group

```text [Python]
shop/main.py
└─ GET /health  (fastapi handler | line 9)
       -> 200 { region, tier }
         + shop/config.setting →
         + shop/config.setting →
         + reads runtime-config SHOP_REGION
         + reads runtime-config SHOP_TIER

     Reaches:
       reads runtime-config:python-env  through setting
```

```text [Ruby]
app/controllers/health_controller.rb
├─ GET /health  (rails handler | line 2)
│      -> 200 { region, tier }
│        + setting →
│        + setting →
│        + reads runtime-config SHOP_REGION
│        + reads runtime-config SHOP_TIER
│
│    Reaches:
│      reads runtime-config:ruby-env  through setting
```

:::

suss reports the variable names on the route that reads them, and not on the helper. The helper's summary records a read of the environment without a name, since its argument is whatever a caller passes, and `Reaches:` shows the route going through it.

`suss ask "what does app/controllers/health_controller.rb reach"` lists them for a file.

## Limitations

- **Raw SQL goes through the libraries that have a pack.** A statement passed to SQLAlchemy's or SQLModel's `text("...")`, to a BigQuery client, to a `pg` connection or to an ActiveRecord connection is read for its kind and its tables. A bare string passed to `session.execute` isn't parsed.
- **Queue sends outside the job libraries aren't classified.** Celery, ActiveJob and Sidekiq sends pair with the workers that run them. A send to SQS, SNS or another bus from Python or Ruby is recorded as an invocation effect. It doesn't become a channel the way it does in the TypeScript packs.
- **Plain Flask** (`@app.route`) has no pack yet.
- **graphql-ruby leaves some of the schema unread:** interfaces, unions and enums. A field's output reads its object type one level deep. A type nested inside that one is listed by name but isn't read.
- **`suss corroborate` is TypeScript only.**

For more detail, read the package READMEs under `packages/adapter/python` and `packages/adapter/ruby`, and the one next to each pack under `packages/framework` and `packages/client`.
