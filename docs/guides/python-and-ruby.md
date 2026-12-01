---
title: Read Python or Ruby
description: Point suss at a FastAPI, flask-restx, Rails or graphql-ruby project and get the same summaries a TypeScript project gives, so both sides compare in one run.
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

The summaries are the same format a TypeScript run writes, so `check` compares a Python handler against a TypeScript client in one pass.

Neither adapter needs an installed interpreter, a virtualenv or a bundle. Both parse with tree-sitter compiled to WASM, which ships inside the CLI.

## Let init pick the packs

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

When `init` looked somewhere and could not read it, it prints that on its own line.

A `setup.py` that computes its dependency list, a conda environment file, or a `Gemfile` with no lock file beside it each get one of those lines. suss cannot suggest a pack for a library that only appears there.

## Which packs read which language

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

A pack for one language cannot run alongside a pack for another in the same command. Within one language you can combine them freely: `-f rails -f activerecord=suss.activerecord.json` gives you the controller actions and the tables each one touches.

### A client built with a base URL

A client built with a base URL sends its requests under that base, joined the way the library joins them:

| Library | How it joins a path to the base |
|---|---|
| httpx | Appends the path to `base_url`. |
| aiohttp | Resolves the path against the base, and refuses a base whose path does not end in `/`, so suss leaves such a base out. |
| Faraday | Resolves the path the way a browser resolves a link, so a path that starts with `/` replaces the base's path. |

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

       !! The path in this route's decorator is not a string literal, so the binding names no path and nothing pairs with it

shop/routers/admin.py
└─ GET ?  (fastapi handler | line 13)

       !! The router this route is declared on is mounted with a prefix that is not a string literal, so the binding names no path and nothing pairs with it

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

**One path from two prefixes.** suss prints `/api/items/{item_id}` as one path, even though no single file writes it out. The router declares `prefix="/items"`, and `app.include_router(items_router, prefix="/api")` mounts it under a second prefix.

The pack joins every prefix on the way from the app, through as many routers mounted onto one another as the project writes, whenever each one settles to a string.

**A branch per return.** `read_stock` shows what the adapter does with a body. Each return becomes a branch with its status and the conditions that lead to it, and `raise HTTPException(status_code=404, ...)` becomes the 404.

FastAPI resolves `Depends(current_user)` on `create_item` itself, and the caller never sends it, so suss leaves it out of the request.

**The 422.** FastAPI itself returns the `422`. When a route reads a path parameter, a query value or a body and that input fails validation, FastAPI responds before the route's body runs. suss gives every such route that branch with no effects on it.

The source does not say when validation fails, so suss cannot read the condition, and the route's `confidence` drops to `medium` or `low`.

**The two `GET ?` lines.** These are routes whose path the source does not state. One reads its path from settings, and the other is mounted under a prefix that comes from the environment. suss keeps their names, gives them no path, and prints why.

A route with no path pairs with nothing. A guessed path would pair it with somebody else's handler, so every finding about it would be about the wrong route.

### What extract reads

| What | Detail |
|---|---|
| Every `.py` file under the directory | Skips `__pycache__`, `.venv`, `venv`, `node_modules` and `.git`. Name a subset with `--files`. |
| The directory you pointed at, plus each checked-out submodule | These are the roots an absolute import resolves against. That is the closest thing a Python project has to a tsconfig's `paths`. |
| The source directories `pyproject.toml` declares | More roots, from setuptools `package-dir` and `packages.find`, hatch `packages`, and poetry `packages`. See [How suss finds import roots](#how-suss-finds-import-roots). |
| The packs | Decorator names come only from the packs. No other part of the adapter contains one. |

suss works out that a directory is Python from a `pyproject.toml`, a requirements file, `setup.py` or `Pipfile`, and failing those from the `.py` files themselves. The packs you ask for also settle it, and `--lang python` sets it directly.

#### How suss finds import roots

A project that declares no source directories and keeps a package under `src/` gets `src/`. So `from orders.routes import router` resolves when the package is at `src/orders`. Running from the repository root reads the same routes as running with `--dir src`.

When `pyproject.toml` cannot be parsed, the run says so and still tries `src/`.

suss marks a module found under two roots as ambiguous and does not resolve it, because only the `sys.path` of a running interpreter decides which one wins.

suss reports a submodule that was never checked out. With `-o` it also writes a note next to the summaries, so a CI job reading the summaries can tell the run was incomplete.

### flask-restx

- Each HTTP-verb-named method on a decorated `Resource` class becomes its own route, the verb from the method name and the path from the decorator's first string argument.
- Werkzeug converters are canonicalized, so `/orders/<int:order_id>` comes out as `/orders/{order_id}` with `order_id` as a path parameter.
- A method with a return annotation gets one transition for that type under a 200.
- `@ns.marshal_with` and `@ns.expect` are not read yet.

A route declared on a namespace is served under the namespace's own path, and the pack composes the two:

```python
from flask_restx import Namespace

ns = Namespace("orders", path="/orders")

@ns.route("/<int:order_id>")
class OrderDetail:
    def get(self, order_id): ...
```

With `api.add_namespace(ns)` somewhere in the files the run reads, that comes out as `GET /orders/{order_id}`. It is served under the `Api`'s `prefix` and the `url_prefix` of the blueprint it is built from, when those are written.

For the composition to happen, the namespace has to state a `path` suss can read, and the `add_namespace` call has to give no path of its own. Written any other way, the route is still discovered under its name, with no path and a recorded reason.

The DESIGN.md of `@suss/adapter-python` has a table of what every spelling means at each site.

### FastAPI

- The verb comes from the decorator's own attribute name, so `@app.post("/orders")` is a POST. `@app.api_route("/orders", methods=["GET", "POST"])` serves each method it lists, and GET when it lists none. The app or router is recognized by construction, `app = FastAPI()` or `router = APIRouter()`, one assignment back from an import of `fastapi`.
- `response_model=` and `status_code=` are taken as what the route declares. With neither written, the return annotation supplies the body. With a body read and no status written, the status is 200.
- A route on a router composes its path from the `prefix` at each `include_router(...)` call on the way from the app and each router's own `prefix`, when every one of them settles on a string.
- A dependency, `Depends(f)` in a `dependencies=[...]` list or a parameter default, a middleware and an exception handler each get a summary of their own, and every route they run around lists them. The Python adapter's DESIGN.md says which registrations are read.

Mounted sub-apps are not read yet.

## Ruby

The rails pack needs nothing from you: `root` defaults to `app` and `routesFile` to `config/routes.rb`.

```bash
npx @suss/cli extract --dir fixtures/ruby-rails -f rails -f activerecord=suss.activerecord.json -o summaries/rails.json
npx @suss/cli inspect summaries/rails.json
```

`suss.activerecord.json` sets which database is behind the connection. ActiveRecord works with several, so the pack has to be told which one:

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
- `resource :profile` routes `update` under both PATCH and PUT, as Rails does, so the one action serves two routes.
- `before_action` filters come through as wrappers, so the summary records that the 401 on every action comes from `require_login`.
- `inspect` prints each filter's tests apart from the action's, in the order a request meets them, because a filter's test is about what the filter reads and says nothing about the action's branches.
- Under `Reaches:`, suss follows the call into the service object and prints the table at the other end, with the chain of calls that leads there.

### The routes file

The pack reads most of the routes grammar:

- `resources` and `resource`, with `only:`, `except:`, `controller:`, `path:` and `module:`
- `param:`, which renames the member segment and the parameter a nested resource gets, so `resources :people, param: :slug` serves `/people/{slug}` and nests under `{person_slug}`
- `shallow: true`, which serves the member routes from the top, as Rails does
- `member` and `collection` blocks, and the `on: :member` keyword form
- nested resources to any depth, each nested parameter spelled from its parent's singular, the way ActiveSupport spells it
- `with_options`, and `.each` over a literal list
- `namespace`, and `scope` with a positional path, `path:` or `module:`
- the bare `get`/`post`/`patch`/`put`/`delete` calls, with `to:`, with `controller:` and `action:`, or in the `"path" => "controller#action"` spelling
- `root`, both spellings
- `match` with `via:`, bound to the first verb listed, and `via: :all` as the wildcard method
- `constraints`, walked as if the block were not there, since it only narrows matching
- `concern` and `concerns`, in both spellings
- `draw(:name)`, read from `config/routes/name.rb` under the scope the draw was written in
- `mount`, for an engine the project keeps in its own tree, which the `engineRoots` option points at
- a gem's block that wraps ordinary routing calls, such as Devise's `devise_scope :user do ... end`, walked like `constraints`

#### What the pack does not read

When the pack cannot read a declaration, it records the gap instead of guessing. The `mount` line above is one of these: the `mount Sidekiq::Web` in the routes file points at a gem's engine outside `engineRoots`, and the gap records which call went unread.

`direct`, the `shallow do ... end` block and a gem routing call like `devise_for` go the same way.

An action the routes file does not reach is still discovered, with its calls followed, only with no boundary.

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
| `root` | required | The directory suss looks under for the class a `mutation:` or `resolver:` reference points at, when no file the run reads declares it. It follows Rails' constant-to-path convention, so `Mutations::CampaignUpdate` is read from `<root>/mutations/campaign_update.rb`. Your layout is your project's, so there is no default and the pack reads nothing without one. A relative path is read against the config file it was written in. |
| `camelize` | `true` | graphql-ruby's schema-wide default for exposing a snake_case symbol camelCased. Set it to `false` when your schema does. A `field` or `argument` call's own `camelize:` still wins for that one name, as it does at runtime. |

#### Fields

A class extending one of graphql-ruby's generated base classes has each `field` call in its body turned into a resolver, named `Campaign.id` from the class's short name with a trailing `Type` stripped. The binding is `graphql-resolver(typeName, fieldName)`, so it pairs against a client operation exactly as a NestJS or Apollo resolver summary does.

The adapter follows a class's whole ancestry, so you do not have to declare an intermediate base class of your own, as long as the run reads the file that declares it.

A run over part of a project, such as `--dir app/graphql/types` with the base kept elsewhere, doesn't find the fields of the types below that base.

`field :total, Integer, resolver_method: :count_all` is read from the type's `count_all` method.

#### Mutations

`field :campaign_update, mutation: Mutations::CampaignUpdate` is followed to the class it points at. suss finds that class the way it finds a call's receiver, in whichever file of the run declares it, so a mutation kept in an engine or a pack directory is read too.

The class's own `field` and `argument` calls become the payload and the arguments, and the field's summary describes its `resolve` method. An `argument` counts as required unless it declares otherwise.

A `ready?` or `authorized?` hook on the class gets a summary of its own. A path through it that raises or returns `false` shows up on the field as an outcome where `resolve` never runs.

#### A field suss cannot read

When suss cannot read a field in Ruby, it leaves that one field without a contract, the same way it leaves one route without a path in Python. `field :status, status_label_for(:organizer)` is discovered as `Organizer.status` with no declared contract at all, instead of a contract that claims the type is unknown.

A `mutation:` reference to a class that no file in the run declares, and that is not where the convention puts it under `root`, gives you the field and no payload.

### Which files it reads

A `Gemfile`, a `Gemfile.lock` or a Rails `config/application.rb` is enough for suss to read a directory as Ruby, and `--lang ruby` states it directly. The walk reads every `.rb` file, skipping `vendor`, `node_modules`, `tmp` and `.git`.

Ruby constants resolve through class and module nesting, and suss does not follow `require`, so Ruby has no equivalent of Python's import roots.

## Configuring a pack

Most packs need nothing from you, because everything they match on is something their library defines. When a pack does need something from you about your project, write it to a JSON file and give the file name on the flag:

```bash
npx @suss/cli extract --lang ruby --dir . -f graphql-ruby=suss.graphql-ruby.json
```

A pack that cannot work without a value stops and says so, instead of quietly reading half a project.

A relative path in an option is read against the config file itself, so the same file works whichever directory you run from.

In a config file kept outside the project, write paths as absolute ones. A relative one points at a folder that does not exist, and the run reports it as `no-path` in the pack health block and as `packPathMissing` in `check --json`.

A pack config states something about your own project. A fact about a package you depend on, such as a module of yours that re-exports a framework, goes in a [dependency stub](/guides/teach-a-dependency) instead.

## Your own wrapper around a route decorator

Most services wrap a framework's route decorator or base class in a module of their own. A [dependency stub](/guides/teach-a-dependency) tells the pack about it.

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

The pack hardcodes only what flask-restx defines. What you called your wrapper is your own choice, so it comes in through the stub.

`suss infer stub myapp` reads the project's own imports and drafts it, one file per wrapper module it finds. The fastapi pack reads the same `re-exports` statement, for a module of yours that re-exports FastAPI's own constructors.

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

## What a file reads from the environment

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

suss reports the variable names on the route that reads them, and not on the helper. The helper's own summary records a read of the environment with no name, since its argument is whatever a caller passes, and `Reaches:` shows the route going through it.

`suss ask "what does app/controllers/health_controller.rb reach"` lists them for a file.

## What you do not get yet

- **Raw SQL goes through the libraries that have a pack.** A statement passed to SQLAlchemy's or SQLModel's `text("...")`, to a BigQuery client, to a `pg` connection or to an ActiveRecord connection is read for its kind and its tables. A bare string passed to `session.execute` is not parsed.
- **Queue sends outside the job libraries are not classified.** Celery, ActiveJob and Sidekiq sends pair with the workers that run them. A send to SQS, SNS or another bus from Python or Ruby is recorded as an invocation effect, and nothing turns it into a channel the way the TypeScript packs do.
- **Plain Flask** (`@app.route`) has no pack yet.
- **graphql-ruby leaves some of the schema unread:** interfaces, unions and enums. A field's output reads its object type one level deep, so a type nested inside that one is named and not read.
- **`suss corroborate` is TypeScript only.**

For more detail, read the package READMEs under `packages/adapter/python` and `packages/adapter/ruby`, and the one next to each pack under `packages/framework` and `packages/client`.
