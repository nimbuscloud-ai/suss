/**
 * When flask-restx sends 400 for a body that doesn't match the model in
 * `@api.expect`. Each app here ran under flask-restx 0.5.1, 1.1.0 and
 * 1.3.2 with an empty JSON object as the body, and the name of its group
 * says the status that came back.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";

import { flaskRestxFramework } from "./index.js";

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) {
    fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

interface Outcomes {
  /** The status of each response, or the class of what's raised, with `~` after one in doubt. */
  outcomes: string[];
  reasons: string[];
}

async function postOf(files: Record<string, string>): Promise<Outcomes> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-restx-expect-"));
  for (const [file, source] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, file), source);
  }
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: [flaskRestxFramework()],
    roots: [dir],
    workspaceRoot: dir,
  });
  const post = summaries.find(({ identity }) => {
    const semantics = identity.boundaryBinding?.semantics;
    return semantics?.name === "rest" && semantics.method === "POST";
  });
  const transitions = post?.transitions ?? [];
  return {
    outcomes: transitions.map(({ output, confidence }) => {
      const status =
        output.type === "response" && output.statusCode?.type === "literal"
          ? String(output.statusCode.value)
          : output.type === "throw"
            ? String(output.exceptionType)
            : output.type;
      return confidence?.level === "low" ? `${status}~` : status;
    }),
    reasons: transitions.flatMap(({ confidence }) =>
      confidence?.level === "low" ? [confidence.reason ?? ""] : [],
    ),
  };
}

const PLAIN = `from flask import Flask
from flask_restx import Api, Model, Namespace, Resource, fields, reqparse

app = Flask(__name__)
api = Api(app)
`;
const ORDER = `order = api.model("Order", {"name": fields.String(required=True)})
`;

function resource(decorators: string, on = "api"): string {
  return `

@${on}.route("/orders")
class Orders(Resource):
    ${decorators}
    def post(self):
        return {"ok": True}
`;
}

describe("the 400 flask-restx sends for a body that doesn't match", () => {
  const SENT_400: Record<string, string> = {
    "the decorator turns it on":
      PLAIN + ORDER + resource("@api.expect(order, validate=True)"),
    "the decorator is a namespace's": `${PLAIN}${ORDER}ns = Namespace("shop")
${resource("@ns.expect(order, validate=True)", "ns")}

api.add_namespace(ns)
`,
    "the decorator takes a list of the model":
      PLAIN + ORDER + resource("@api.expect([order], validate=True)"),
    "the decorator takes the setting from a constant": `${PLAIN}VALIDATE = True
${ORDER}${resource("@api.expect(order, validate=VALIDATE)")}`,
    "the model is a Model": `${PLAIN}order = Model("Order", {"name": fields.String(required=True)})
api.add_model(order.name, order)
${resource("@api.expect(order, validate=True)")}`,
    "the model inherits from another": `${PLAIN}${ORDER}gift = api.inherit("Gift", order, {"note": fields.String})
${resource("@api.expect(gift, validate=True)")}`,
    "the model is a JSON schema": `${PLAIN}order = api.schema_model("Order", {"required": ["name"], "type": "object"})
${resource("@api.expect(order, validate=True)")}`,
    "a function returns the model": `${PLAIN}

def order_model():
    return api.model("Order", {"name": fields.String(required=True)})


order = order_model()
${resource("@api.expect(order, validate=True)")}`,
    "a parser is documented beside the model": `${PLAIN}${ORDER}parser = api.parser()
${resource("@api.expect(parser, order, validate=True)")}`,
    "the outer of two decorators turns it on": `${PLAIN}${ORDER}${resource(`@api.expect(order, validate=True)
    @api.expect(order, validate=False)`)}`,
    "another decorator is above it": `import functools

${PLAIN}${ORDER}

def login_required(view):
    @functools.wraps(view)
    def inner(*args, **kwargs):
        return view(*args, **kwargs)
    return inner
${resource(`@login_required
    @api.doc("add_order")
    @api.expect(order, validate=True)`)}`,
  };

  it.each(Object.entries(SENT_400))("is there when %s", async (_, source) => {
    expect(await postOf({ "main.py": source })).toEqual({
      outcomes: ["400", "200"],
      reasons: [],
    });
  });

  const SENT_200: Record<string, string> = {
    "nothing turns it on": PLAIN + ORDER + resource("@api.expect(order)"),
    "the decorator turns it off":
      PLAIN + ORDER + resource("@api.expect(order, validate=False)"),
    "the decorator passes None":
      PLAIN + ORDER + resource("@api.expect(order, validate=None)"),
    "the decorator documents a parser": `${PLAIN}parser = reqparse.RequestParser()
parser.add_argument("name", required=True)
${resource("@api.expect(parser, validate=True)")}`,
    "the decorator documents the API's parser": `${PLAIN}parser = api.parser()
parser.add_argument("name", required=True)
${resource("@api.expect(parser, validate=True)")}`,
    "the list has two models":
      PLAIN + ORDER + resource("@api.expect([order, order], validate=True)"),
    "the model is in a tuple":
      PLAIN + ORDER + resource("@api.expect((order,), validate=True)"),
    "the outer of two decorators turns it off": `${PLAIN}${ORDER}${resource(`@api.expect(order, validate=False)
    @api.expect(order, validate=True)`)}`,
    "the decorator is on the class": `${PLAIN}${ORDER}

@api.route("/orders")
@api.expect(order, validate=True)
class Orders(Resource):
    def post(self):
        return {"ok": True}
`,
  };

  it.each(Object.entries(SENT_200))(
    "isn't there when %s",
    async (_, source) => {
      expect(await postOf({ "main.py": source })).toEqual({
        outcomes: ["200"],
        reasons: [],
      });
    },
  );

  const IN_DOUBT: Record<string, [string, string]> = {
    "the models are unpacked from a list": [
      `${PLAIN}${ORDER}models = [order]
${resource("@api.expect(*models, validate=True)")}`,
      "api.expect(*models, validate=True)",
    ],
    "the model is one of two values": [
      `import os

${PLAIN}${ORDER}parser = api.parser()
shape = order if os.environ.get("MODEL") else parser
${resource("@api.expect(shape, validate=True)")}`,
      "shape",
    ],
    "the setting comes from the environment": [
      `import os

${PLAIN}${ORDER}VALIDATE = os.environ.get("VALIDATE") == "1"
${resource("@api.expect(order, validate=VALIDATE)")}`,
      "VALIDATE",
    ],
    "the setting is in a dict passed with two stars": [
      `${PLAIN}options = {"validate": True}
${ORDER}${resource("@api.expect(order, **options)")}`,
      "validate",
    ],
    "the model is looked up by its name": [
      `${PLAIN}api.model("Order", {"name": fields.String(required=True)})
${resource('@api.expect(api.models["Order"], validate=True)')}`,
      'api.models["Order"]',
    ],
  };

  it.each(Object.entries(IN_DOUBT))(
    "is in doubt when %s",
    async (_, [source, unread]) => {
      expect(await postOf({ "main.py": source })).toEqual({
        outcomes: ["400~", "200"],
        reasons: [
          `suss couldn't read \`${unread}\`, which decides whether \`expect\` checks the request`,
        ],
      });
    },
  );

  it("reads the model from another file", async () => {
    expect(
      await postOf({
        "main.py": `${PLAIN}
from models import order
${resource("@api.expect(order, validate=True)")}`,
        "models.py": `from flask_restx import Model, fields

order = Model("Order", {"name": fields.String(required=True)})
`,
      }),
    ).toEqual({ outcomes: ["400", "200"], reasons: [] });
  });

  it("gives an error handler's status to the refusal it catches", async () => {
    const { outcomes } = await postOf({
      "main.py": `from werkzeug.exceptions import BadRequest

${PLAIN}${ORDER}

@api.errorhandler(BadRequest)
def bad(error):
    return {"message": "no"}, 422
${resource("@api.expect(order, validate=True)")}`,
    });

    expect(outcomes).toContain("422");
    expect(outcomes).not.toContain("400");
  });
});
