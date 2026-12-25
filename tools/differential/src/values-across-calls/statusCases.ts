/**
 * Fixed route-status programs across Express (JS/TS), FastAPI (Python), and
 * Rails (Ruby). Each tests helpers that send a status, set a status before
 * returning, or raise a status error, combined with cross-call value changes.
 */

import type { LanguageName } from "./languages.js";
import type { Files } from "./writer.js";

export interface FixedStatusCase {
  /** One `(route, status)` pair the runs must observe, e.g. `"GET /orders 409"`. */
  readonly observes: string;
  readonly files: Readonly<Record<LanguageName, Files>>;
}

function railsRoutes(routes: readonly [string, string][]): string {
  const lines = routes.map(
    ([routePath, action]) => `  get "${routePath}", to: "items#${action}"`,
  );
  return `Rails.application.routes.draw do\n${lines.join("\n")}\nend\n`;
}

export const STATUS_CASES: Readonly<Record<string, FixedStatusCase>> = {
  "helper sends a status parameter": {
    observes: "GET /users 409",
    files: {
      javascript: {
        "main.ts": `
import express from "express";

const app = express();

function reply(res, code) {
  res.status(code).json({ ok: true });
}

app.get("/orders", (req, res) => {
  reply(res, 201);
});

app.get("/users", (req, res) => {
  reply(res, 409);
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


def reply(code):
    return JSONResponse({"ok": True}, status_code=code)


@app.get("/orders")
def orders():
    return reply(201)


@app.get("/users")
def users():
    return reply(409)
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([
          ["/orders", "orders"],
          ["/users", "users"],
        ]),
        "app/controllers/items_controller.rb": `
class ItemsController < ApplicationController
  def orders
    reply(201)
  end

  def users
    reply(409)
  end

  private

  def reply(code)
    render json: { ok: true }, status: code
  end
end
`,
      },
    },
  },
  "helper sends status from a shared object field written by another call": {
    observes: "GET /orders 409",
    files: {
      javascript: {
        "main.ts": `
import express from "express";

const app = express();
const state = { code: 200 };

function markConflict() {
  state.code = 409;
}

function reply(res) {
  res.status(state.code).json({ ok: true });
}

app.get("/orders", (req, res) => {
  markConflict();
  reply(res);
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()
state = {"code": 200}


def mark_conflict():
    state["code"] = 409


def reply():
    return JSONResponse({"ok": True}, status_code=state["code"])


@app.get("/orders")
def orders():
    mark_conflict()
    return reply()
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([["/orders", "orders"]]),
        "app/controllers/items_controller.rb": `
class ItemsController < ApplicationController
  def orders
    @state = { code: 200 }
    mark_conflict
    reply
  end

  private

  def mark_conflict
    @state[:code] = 409
  end

  def reply
    render json: { ok: true }, status: @state[:code]
  end
end
`,
      },
    },
  },
  "helper sends status from a mutated parameter object": {
    observes: "GET /orders 409",
    files: {
      javascript: {
        "main.ts": `
import express from "express";

const app = express();

function update(box) {
  box.code = 409;
}

function reply(res, box) {
  res.status(box.code).json({ ok: true });
}

app.get("/orders", (req, res) => {
  const box = { code: 200 };
  update(box);
  reply(res, box);
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()


def update(box):
    box["code"] = 409


def reply(box):
    return JSONResponse({"ok": True}, status_code=box["code"])


@app.get("/orders")
def orders():
    box = {"code": 200}
    update(box)
    return reply(box)
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([["/orders", "orders"]]),
        "app/controllers/items_controller.rb": `
class ItemsController < ApplicationController
  def orders
    box = { code: 200 }
    update(box)
    reply(box)
  end

  private

  def update(box)
    box[:code] = 409
  end

  def reply(box)
    render json: { ok: true }, status: box[:code]
  end
end
`,
      },
    },
  },
  "helper sends status chosen by a branch inside the helper": {
    observes: "GET /orders 409",
    files: {
      javascript: {
        "main.ts": `
import express from "express";
import { flag } from "toolkit";

const app = express();

function reply(res) {
  if (flag()) {
    res.status(201).json({ ok: true });
  } else {
    res.status(409).json({ ok: false });
  }
}

app.get("/orders", (req, res) => {
  reply(res);
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from toolkit import flag

app = FastAPI()


def reply():
    if flag():
        return JSONResponse({"ok": True}, status_code=201)
    return JSONResponse({"ok": False}, status_code=409)


@app.get("/orders")
def orders():
    return reply()
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([["/orders", "orders"]]),
        "app/controllers/items_controller.rb": `
class ItemsController < ApplicationController
  def orders
    reply
  end

  private

  def reply
    if Toolkit.flag
      render json: { ok: true }, status: 201
    else
      render json: { ok: false }, status: 409
    end
  end
end
`,
      },
    },
  },
  "helper sets status before returning and route sends the body": {
    observes: "GET /orders 201",
    files: {
      javascript: {
        "main.ts": `
import express from "express";

const app = express();

function markStatus(res, code) {
  res.status(code);
}

app.get("/orders", (req, res) => {
  markStatus(res, 201);
  res.json({ ok: true });
});

app.get("/users", (req, res) => {
  markStatus(res, 202);
  res.json({ ok: true });
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI, Response

app = FastAPI()


def mark_status(response, code):
    response.status_code = code


@app.get("/orders")
def orders(response: Response):
    mark_status(response, 201)
    return {"ok": True}


@app.get("/users")
def users(response: Response):
    mark_status(response, 202)
    return {"ok": True}
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([
          ["/orders", "orders"],
          ["/users", "users"],
        ]),
        "app/controllers/items_controller.rb": `
class ItemsController < ApplicationController
  def orders
    mark_status(201)
    render json: { ok: true }
  end

  def users
    mark_status(202)
    render json: { ok: true }
  end

  private

  def mark_status(code)
    response.status = code
  end
end
`,
      },
    },
  },
  "helper sets status conditionally before returning": {
    observes: "GET /orders 202",
    files: {
      javascript: {
        "main.ts": `
import express from "express";
import { flag } from "toolkit";

const app = express();

function maybeAccept(res) {
  if (flag()) {
    res.status(202);
  }
}

app.get("/orders", (req, res) => {
  maybeAccept(res);
  res.json({ ok: true });
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI, Response
from toolkit import flag

app = FastAPI()


def maybe_accept(response):
    if flag():
        response.status_code = 202


@app.get("/orders")
def orders(response: Response):
    maybe_accept(response)
    return {"ok": True}
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([["/orders", "orders"]]),
        "app/controllers/items_controller.rb": `
class ItemsController < ApplicationController
  def orders
    maybe_accept
    render json: { ok: true }
  end

  private

  def maybe_accept
    response.status = 202 if Toolkit.flag
  end
end
`,
      },
    },
  },
  "two helpers set status in sequence before route sends": {
    observes: "GET /orders 409",
    files: {
      javascript: {
        "main.ts": `
import express from "express";

const app = express();

function markCreated(res) {
  res.status(201);
}

function markConflict(res) {
  res.status(409);
}

app.get("/orders", (req, res) => {
  markCreated(res);
  markConflict(res);
  res.json({ ok: false });
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI, Response

app = FastAPI()


def mark_created(response):
    response.status_code = 201


def mark_conflict(response):
    response.status_code = 409


@app.get("/orders")
def orders(response: Response):
    mark_created(response)
    mark_conflict(response)
    return {"ok": False}
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([["/orders", "orders"]]),
        "app/controllers/items_controller.rb": `
class ItemsController < ApplicationController
  def orders
    mark_created
    mark_conflict
    render json: { ok: false }
  end

  private

  def mark_created
    response.status = 201
  end

  def mark_conflict
    response.status = 409
  end
end
`,
      },
    },
  },
  "helper raises an HTTP status error": {
    observes: "GET /orders 409",
    files: {
      javascript: {
        "main.ts": `
import express from "express";

const app = express();

function failWith(code) {
  throw { status: code };
}

app.get("/orders", (req, res) => {
  try {
    failWith(409);
    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(err.status).json({ ok: false });
  }
});

app.get("/users", (req, res) => {
  try {
    failWith(404);
    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(err.status).json({ ok: false });
  }
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI, HTTPException

app = FastAPI()


def fail_with(code):
    raise HTTPException(status_code=code, detail="fail")


@app.get("/orders")
def orders():
    fail_with(409)
    return {"ok": True}


@app.get("/users")
def users():
    fail_with(404)
    return {"ok": True}
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([
          ["/orders", "orders"],
          ["/users", "users"],
        ]),
        "app/controllers/items_controller.rb": `
class StatusError < StandardError
  attr_reader :status

  def initialize(status)
    @status = status
    super("status")
  end
end

class ItemsController < ApplicationController
  def orders
    fail_with(409)
    render json: { ok: true }, status: 200
  rescue StatusError => err
    render json: { ok: false }, status: err.status
  end

  def users
    fail_with(404)
    render json: { ok: true }, status: 200
  rescue StatusError => err
    render json: { ok: false }, status: err.status
  end

  private

  def fail_with(code)
    raise StatusError.new(code)
  end
end
`,
      },
    },
  },
  "helper raises conditionally and route sends 200 otherwise": {
    observes: "GET /orders 409",
    files: {
      javascript: {
        "main.ts": `
import express from "express";
import { flag } from "toolkit";

const app = express();

function guardOrder() {
  if (flag()) {
    throw { status: 409 };
  }
}

app.get("/orders", (req, res) => {
  try {
    guardOrder();
    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(err.status).json({ ok: false });
  }
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from toolkit import flag

app = FastAPI()


def guard_order():
    if flag():
        raise HTTPException(status_code=409, detail="conflict")


@app.get("/orders")
def orders():
    guard_order()
    return JSONResponse({"ok": True}, status_code=200)
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([["/orders", "orders"]]),
        "app/controllers/items_controller.rb": `
class StatusError < StandardError
  attr_reader :status

  def initialize(status)
    @status = status
    super("status")
  end
end

class ItemsController < ApplicationController
  def orders
    guard_order
    render json: { ok: true }, status: 200
  rescue StatusError => err
    render json: { ok: false }, status: err.status
  end

  private

  def guard_order
    raise StatusError.new(409) if Toolkit.flag
  end
end
`,
      },
    },
  },
  "stored callback writes shared status before helper responds": {
    observes: "GET /orders 409",
    files: {
      javascript: {
        "main.ts": `
import express from "express";
import { check, later } from "toolkit";

const app = express();
let code = 200;

function reply(res) {
  res.status(code).json({ ok: true });
}

app.get("/orders", (req, res) => {
  later(() => {
    code = 409;
  });
  check();
  reply(res);
});
`,
      },
      python: {
        "main.py": `
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from toolkit import check, later

app = FastAPI()
code = 200


def set_conflict():
    global code
    code = 409


def reply():
    return JSONResponse({"ok": True}, status_code=code)


@app.get("/orders")
def orders():
    later(set_conflict)
    check()
    return reply()
`,
      },
      ruby: {
        "config/routes.rb": railsRoutes([["/orders", "orders"]]),
        "app/controllers/items_controller.rb": `
class ItemsController < ApplicationController
  def orders
    @code = 200
    Toolkit.later { @code = 409 }
    Toolkit.check
    reply
  end

  private

  def reply
    render json: { ok: true }, status: @code
  end
end
`,
      },
    },
  },
};
