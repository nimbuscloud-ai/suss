---
title: Route tables and test cases
description: Declare separate route files with RouteTableDeclaration and composeRoutes, and declare test runners with testCases across TypeScript, Python and Ruby.
---

# Route tables and test cases

Two common framework patterns live outside individual call sites: a route table that maps paths to controller actions in a separate file, and a test runner that collects test cases across files. Both are declared as data through `@suss/recognize`.

## Route tables

Some frameworks keep routing in a dedicated file (like Rails' `config/routes.rb`) instead of registering handlers inline next to each route body. A `RouteTableDeclaration` describes the routing DSL once, and `composeRoutes(table, sources)` walks the file through the adapter's module ops to produce a `RouteSet`.

A declaration states four things:

- `roots`: where route declarations live (`calledOn`, `kinds` for draw order, and `children` such as `{ in: "block" }`).
- `handler`: how controller and action names join (`separator: "#"`, `namespaceJoin: "/"`).
- `loops`: iterator methods like `["each"]` that the walker unrolls when iterating over constant lists.
- `roles`: a table mapping each DSL method name to its role:
  - `serves`: registers an HTTP method and path for a handler (`get`, `post`, `match`).
  - `scopes`: adds a path prefix, a module namespace, or both (`namespace`, `scope`).
  - `expands`: expands one declaration into a table of routes (`resources`, `resource`) using `ExpansionRow` entries.
  - `mount`: records a sub-app mounted under a path prefix.
  - `include`: pulls in another routes file (`draw`).
  - `defaults`: sets default route parameters for nested entries.

It can also state `outside`, for a language where the routes file can run other code. `runs` lists the calls that run another file or a text, such as `load`, and `router` is how a block writes the router when it passes it to a function (`self` in Ruby). `composeRoutes` then adds a gap for each such line, and for a loop over a list it can't read, with the path around it.

Here is a trimmed `RouteTableDeclaration` for a Ruby router DSL:

```ts
import { composeRoutes } from "@suss/recognize";
import type { RouteTableDeclaration, ServesRole } from "@suss/recognize";

const verb = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: [{ pair: "key" }, { at: 0 }],
  handler: [{ keyword: "to" }, { pair: "value" }],
});

const ROUTES: RouteTableDeclaration = {
  roots: {
    calledOn: "routes",
    kinds: { draw: 0 },
    children: { in: "block" },
  },
  handler: { separator: "#", namespaceJoin: "/" },
  loops: ["each"],
  roles: {
    get: verb("GET"),
    post: verb("POST"),
    namespace: { role: "scopes", both: { at: 0 }, children: { in: "block" } },
    resources: {
      role: "expands",
      rows: {
        index: [{ method: "GET", suffix: "" }],
        show: [{ method: "GET", suffix: "{member}" }],
        create: [{ method: "POST", suffix: "" }],
      },
      controllerNaming: "plural",
      member: { param: "id" },
      nested: "underMember",
      only: { keyword: "only" },
      except: { keyword: "except" },
      children: { in: "block" },
    },
  },
};
```

`composeRoutes(ROUTES, sources)` returns every resolved route (mapping controller + action to method and path), any mounted sub-apps under `elsewhere`, and a `gaps` list for DSL calls the table didn't recognize so the run reports them instead of dropping routes quietly.

Here is the Rails pack running its `RouteTableDeclaration` over `config/routes.rb` and two controllers:

<!-- suss:example -->

Routes in `config/routes.rb`:

<!-- suss:file config/routes.rb -->

```ruby
Rails.application.routes.draw do
  namespace :admin do
    resources :tickets, only: [:index, :show, :create]
  end
  get "/health", to: "health#show"
end
```

Controllers in `app/controllers/admin/tickets_controller.rb` and `app/controllers/health_controller.rb`:

<!-- suss:file app/controllers/admin/tickets_controller.rb -->

```ruby
class Admin::TicketsController < ApplicationController
  def index
    render json: []
  end

  def show
    render json: { id: params[:id] }
  end

  def create
    render json: { created: true }, status: :created
  end
end
```

<!-- suss:file app/controllers/health_controller.rb -->

```ruby
class HealthController < ApplicationController
  def show
    render json: { ok: true }
  end
end
```

Extract and inspect:

```bash
suss extract --lang ruby --dir . -f rails -o summaries.json
suss inspect summaries.json
```

```
app/controllers/admin/tickets_controller.rb
├─ GET /admin/tickets  (rails handler | line 2)
│      -> 200 [any]
│
├─ GET /admin/tickets/{id}  (rails handler | line 6)
│      -> 200 { id }
│
└─ POST /admin/tickets  (rails handler | line 10)
       -> 201 { created }

app/controllers/health_controller.rb
└─ GET /health  (rails handler | line 2)
       -> 200 { ok }

4 summaries.
```

`namespace :admin` prefixed both the URL (`/admin/...`) and the controller (`Admin::TicketsController`), and `resources :tickets, only: [:index, :show, :create]` expanded into three routes.

## Test runner cases

A test pack discovers each test case as a `test` unit named by its title path. `suss check --intent` uses those units to check that a test covers a scenario and still reaches the code it tests. Every language uses the same `testCases` discovery match.

### Call-based runners (TypeScript and Ruby)

Runners like Vitest, Jest and RSpec declare groups and cases by calling functions (`describe`, `it`, `test`). Set `calls` on `testCases`:

```ts
const TEST_CASES = {
  type: "testCases" as const,
  files: { matching: ["*.test.*", "*.spec.*"] },
  calls: {
    from: { origin: "imported" as const, importedFrom: ["spec-kit"] },
    body: "function" as const, // "block" in Ruby
    groups: { names: ["describe", "suite"] },
    cases: { names: ["it", "test"] },
    modifiers: {
      skip: ["skip", "todo"],
      takingArguments: ["skipIf", "runIf"],
      perRow: ["each", "for"],
    },
  },
};
```

- `from` pins calls to the runner's import (`imported`) or global (`global("RSpec")` in Ruby). Add `globalsIn` when a runner can expose globals without imports in matching test files.
- `body` is `"function"` in TypeScript (callback argument) or `"block"` in Ruby (`do ... end`).
- `modifiers` marks skipped, conditional and parameterized cases (`it.skip`, `it.each`).
- `mocks` lists module replacement calls such as `vi.mock` so suss knows when a test replaced an actual dependency.

<!-- suss:example -->

Vitest example in `src/tickets.ts` and `src/tickets.test.ts`:

<!-- suss:file src/tickets.ts -->

```ts
export function closeTicket(id: string) {
  return id ? "closed" : "invalid";
}
```

<!-- suss:file src/tickets.test.ts -->

```ts
import { describe, expect, it } from "vitest";
import { closeTicket } from "./tickets.js";

describe("tickets", () => {
  it("closes an open ticket", () => {
    expect(closeTicket("t-1")).toBe("closed");
  });

  it.skip("reopens an archived ticket", () => {
    expect(closeTicket("t-2")).toBe("open");
  });
});
```

Extract and inspect:

```bash
suss extract --dir src -f vitest -o summaries.json
suss inspect summaries.json
```

```
tickets.test.ts
├─ tickets > closes an open ticket  (line 5)
│      -> return
│        + tickets.closeTicket →
│        + expect
│        + expect(closeTicket("t-1")).toBe
│
└─ tickets > reopens an archived ticket  (line 9)
       -> return
         + tickets.closeTicket →
         + expect
         + expect(closeTicket("t-2")).toBe

tickets.ts
└─ closeTicket  (reachable library | line 1)
       if  id
         -> return "closed"
       else
         -> return "invalid"

3 summaries.
```

RSpec in Ruby uses the same `testCases` match with `body: "block"` and `skipped: ["xit", ...]` for skipped variants:

<!-- suss:example -->

Ruby spec in `spec/tickets_spec.rb`:

<!-- suss:file spec/tickets_spec.rb -->

```ruby
RSpec.describe "tickets" do
  it "closes an open ticket" do
    expect(close_ticket("t-1")).to eq("closed")
  end

  xit "reopens an archived ticket" do
    expect(close_ticket("t-2")).to eq("open")
  end
end
```

Extract and inspect:

```bash
suss extract --lang ruby --dir spec -f rspec -o summaries.json
suss inspect summaries.json
```

```
tickets_spec.rb
├─ tickets > closes an open ticket  (line 2)
│      -> return
│        + close_ticket
│
└─ tickets > reopens an archived ticket  (line 6)
       -> return
         + close_ticket

2 summaries.
```

### Function and class runners (Python)

Runners like pytest and unittest collect top-level functions and class methods by name pattern and base class instead of nested calls:

```ts
const PYTEST_CASES = {
  type: "testCases" as const,
  files: { matching: ["test_*.py", "*_test.py"] },
  functions: { pattern: "^test" },
  classes: {
    named: "^Test",
    inherits: [{ from: ["unittest"], named: ["TestCase", "IsolatedAsyncioTestCase"] }],
    nested: true,
    methods: { pattern: "^test" },
  },
  before: {
    module: { always: ["setup_module"], forFunctions: ["setup_function"] },
    methods: {
      byName: ["setup_class", "setup_method"],
      byAncestry: ["setUpClass", "setUp", "asyncSetUp"],
    },
  },
  skips: {
    decorators: {
      origins: [{ origin: "global" as const, paths: ["pytest.mark.skip", "pytest.mark.skipif"] }],
      variable: "pytestmark",
    },
  },
};
```

<!-- suss:example -->

Python test in `tests/test_tickets.py`:

<!-- suss:file tests/test_tickets.py -->

```python
import pytest


def close_ticket(ticket_id: str):
    return "closed"


def test_closes_open_ticket():
    assert close_ticket("t-1") == "closed"


@pytest.mark.skip(reason="not yet wired")
def test_reopens_archived_ticket():
    assert close_ticket("t-2") == "open"
```

Extract and inspect:

```bash
suss extract --lang python --dir tests -f pytest -o summaries.json
suss inspect summaries.json
```

```
test_tickets.py
├─ close_ticket  (reachable library | line 4)
│      -> return
│
├─ test_closes_open_ticket  (line 8)
│      -> return
│        + close_ticket →
│
└─ test_reopens_archived_ticket  (line 13)
       -> return
         + close_ticket →

3 summaries.
```
