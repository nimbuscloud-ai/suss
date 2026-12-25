/**
 * Seeded generator of small route-status programs across Express (JS/TS),
 * FastAPI (Python), and Rails (Ruby). Each program has two routes calling
 * helpers that send a status, set a status before returning, or raise a
 * status error, combined with cross-call value changes.
 */

import type { LanguageName } from "./languages.js";
import type { Files } from "./writer.js";

const STATUS_CODES = [200, 201, 202, 400, 404, 409, 422] as const;

class Dice {
  private state: number;

  constructor(seed: number) {
    this.state = Math.imul(seed + 1, 0x9e3779b1) >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), this.state | 1);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  }

  chance(part: number): boolean {
    return this.next() < part;
  }

  pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.next() * list.length)] as T;
  }
}

type HelperKind = "send" | "set" | "raise";
type ValuePattern =
  | "param"
  | "shared-object"
  | "mutated-param"
  | "branch"
  | "stored-callback"
  | "double-set";

interface StatusSpec {
  readonly helperKind: HelperKind;
  readonly pattern: ValuePattern;
  readonly code1: number;
  readonly code2: number;
  readonly altCode: number;
  readonly hasBranch: boolean;
}

function pickDistinct(dice: Dice): [number, number, number] {
  const first = dice.pick(STATUS_CODES);
  const rest1 = STATUS_CODES.filter((c) => c !== first);
  const second = dice.pick(rest1);
  const rest2 = rest1.filter((c) => c !== second);
  const third = dice.pick(rest2);
  return [first, second, third];
}

function makeSpec(seed: number): StatusSpec {
  const dice = new Dice(seed * 7919 + 17);
  const [code1, code2, altCode] = pickDistinct(dice);
  const helperKind = dice.pick<HelperKind>(["send", "set", "raise"]);
  const pattern = dice.pick<ValuePattern>([
    "param",
    "shared-object",
    "mutated-param",
    "branch",
    "stored-callback",
    "double-set",
  ]);
  return {
    helperKind,
    pattern,
    code1,
    code2,
    altCode,
    hasBranch: dice.chance(0.4),
  };
}

function writeExpress(spec: StatusSpec): Files {
  const { helperKind, pattern, code1, code2, altCode, hasBranch } = spec;
  const usesFlag = pattern === "branch" || hasBranch;
  const usesCheck = pattern === "stored-callback";
  const toolkitImports = [
    ...(usesCheck ? ["check"] : []),
    ...(usesFlag ? ["flag"] : []),
    ...(usesCheck ? ["later"] : []),
  ];
  const importLine =
    toolkitImports.length === 0
      ? ""
      : `import { ${toolkitImports.join(", ")} } from "toolkit";\n`;

  const applyCode = (expr: string): string => {
    if (helperKind === "send") {
      return `res.status(${expr}).json({ ok: true });`;
    }
    if (helperKind === "set") {
      return `res.status(${expr});`;
    }
    return `throw { status: ${expr} };`;
  };

  const finishRoute = (call: string): string => {
    if (helperKind === "send") {
      return `  ${call}`;
    }
    if (helperKind === "set") {
      return `  ${call}\n  res.json({ ok: true });`;
    }
    return [
      "  try {",
      `    ${call}`,
      `    res.status(${altCode}).json({ ok: true });`,
      "  } catch (err) {",
      "    res.status(err.status).json({ ok: false });",
      "  }",
    ].join("\n");
  };

  const helperArgs = helperKind === "raise" ? "code" : "res, code";
  const passArgs = (expr: string) =>
    helperKind === "raise" ? expr : `res, ${expr}`;

  if (pattern === "double-set") {
    const body = `${importLine}import express from "express";

const app = express();

function setFirst(res, code) {
  res.status(code);
}

function setSecond(res, code) {
  res.status(code);
}

app.get("/r1", (req, res) => {
  setFirst(res, ${code1});
  setSecond(res, ${altCode});
  res.json({ ok: true });
});

app.get("/r2", (req, res) => {
  setFirst(res, ${code2});
  ${hasBranch ? `if (flag()) { setSecond(res, ${altCode}); }` : `setSecond(res, ${code1});`}
  res.json({ ok: true });
});
`;
    return { "main.ts": body };
  }

  if (pattern === "shared-object") {
    const body = `${importLine}import express from "express";

const app = express();
const state = { code: ${code1} };

function setCode(next) {
  state.code = next;
}

function act(${helperKind === "raise" ? "" : "res"}) {
  ${applyCode("state.code")}
}

app.get("/r1", (req, res) => {
  setCode(${altCode});
${finishRoute(`act(${helperKind === "raise" ? "" : "res"});`)}
});

app.get("/r2", (req, res) => {
  ${hasBranch ? `if (flag()) { setCode(${code2}); }` : `setCode(${code2});`}
${finishRoute(`act(${helperKind === "raise" ? "" : "res"});`)}
});
`;
    return { "main.ts": body };
  }

  if (pattern === "mutated-param") {
    const body = `${importLine}import express from "express";

const app = express();

function mutate(box, next) {
  box.code = next;
}

function act(${helperKind === "raise" ? "box" : "res, box"}) {
  ${applyCode("box.code")}
}

app.get("/r1", (req, res) => {
  const box = { code: ${code1} };
  mutate(box, ${altCode});
${finishRoute(`act(${helperKind === "raise" ? "box" : "res, box"});`)}
});

app.get("/r2", (req, res) => {
  const box = { code: ${code2} };
  ${hasBranch ? `if (flag()) { mutate(box, ${altCode}); }` : `mutate(box, ${code1});`}
${finishRoute(`act(${helperKind === "raise" ? "box" : "res, box"});`)}
});
`;
    return { "main.ts": body };
  }

  if (pattern === "stored-callback") {
    const body = `${importLine}import express from "express";

const app = express();
let current = ${code1};

function act(${helperKind === "raise" ? "" : "res"}) {
  ${applyCode("current")}
}

app.get("/r1", (req, res) => {
  later(() => {
    current = ${altCode};
  });
  check();
${finishRoute(`act(${helperKind === "raise" ? "" : "res"});`)}
});

app.get("/r2", (req, res) => {
  current = ${code2};
${finishRoute(`act(${helperKind === "raise" ? "" : "res"});`)}
});
`;
    return { "main.ts": body };
  }

  const branchLine =
    pattern === "branch"
      ? `  if (flag()) {\n    ${applyCode(String(altCode))}\n    return;\n  }\n`
      : "";
  const body = `${importLine}import express from "express";

const app = express();

function act(${helperArgs}) {
${branchLine}  ${applyCode("code")}
}

app.get("/r1", (req, res) => {
${finishRoute(`act(${passArgs(String(code1))});`)}
});

app.get("/r2", (req, res) => {
${finishRoute(`act(${passArgs(String(code2))});`)}
});
`;
  return { "main.ts": body };
}

function writeFastApi(spec: StatusSpec): Files {
  const { helperKind, pattern, code1, code2, altCode, hasBranch } = spec;
  const usesFlag = pattern === "branch" || hasBranch;
  const usesCheck = pattern === "stored-callback";
  const toolkitImports = [
    ...(usesCheck ? ["check"] : []),
    ...(usesFlag ? ["flag"] : []),
    ...(usesCheck ? ["later"] : []),
  ];
  const toolkitLine =
    toolkitImports.length === 0
      ? ""
      : `from toolkit import ${toolkitImports.join(", ")}\n`;

  if (pattern === "double-set") {
    const body = `from fastapi import FastAPI, Response
${toolkitLine}
app = FastAPI()


def set_first(response, code):
    response.status_code = code


def set_second(response, code):
    response.status_code = code


@app.get("/r1")
def r1(response: Response):
    set_first(response, ${code1})
    set_second(response, ${altCode})
    return {"ok": True}


@app.get("/r2")
def r2(response: Response):
    set_first(response, ${code2})
    ${hasBranch ? `if flag():\n        set_second(response, ${altCode})` : `set_second(response, ${code1})`}
    return {"ok": True}
`;
    return { "main.py": body };
  }

  const fastapiImports =
    helperKind === "set"
      ? "from fastapi import FastAPI, Response\n"
      : helperKind === "raise"
        ? "from fastapi import FastAPI, HTTPException\n"
        : "from fastapi import FastAPI\nfrom fastapi.responses import JSONResponse\n";

  const applyCode = (expr: string): string => {
    if (helperKind === "send") {
      return `return JSONResponse({"ok": True}, status_code=${expr})`;
    }
    if (helperKind === "set") {
      return `response.status_code = ${expr}`;
    }
    return `raise HTTPException(status_code=${expr}, detail="fail")`;
  };

  const routeParam = helperKind === "set" ? "response: Response" : "";
  const callRoute = (call: string): string => {
    if (helperKind === "send") {
      return `    return ${call}`;
    }
    return `    ${call}\n    return {"ok": True}`;
  };

  if (pattern === "shared-object") {
    const actParams = helperKind === "set" ? "response" : "";
    const body = `${fastapiImports}${toolkitLine}
app = FastAPI()
state = {"code": ${code1}}


def set_code(next_code):
    state["code"] = next_code


def act(${actParams}):
    ${applyCode('state["code"]')}


@app.get("/r1")
def r1(${routeParam}):
    set_code(${altCode})
${callRoute(`act(${actParams})`)}


@app.get("/r2")
def r2(${routeParam}):
    ${hasBranch ? `if flag():\n        set_code(${code2})` : `set_code(${code2})`}
${callRoute(`act(${actParams})`)}
`;
    return { "main.py": body };
  }

  if (pattern === "mutated-param") {
    const actParams = helperKind === "set" ? "response, box" : "box";
    const body = `${fastapiImports}${toolkitLine}
app = FastAPI()


def mutate(box, next_code):
    box["code"] = next_code


def act(${actParams}):
    ${applyCode('box["code"]')}


@app.get("/r1")
def r1(${routeParam}):
    box = {"code": ${code1}}
    mutate(box, ${altCode})
${callRoute(`act(${actParams})`)}


@app.get("/r2")
def r2(${routeParam}):
    box = {"code": ${code2}}
    ${hasBranch ? `if flag():\n        mutate(box, ${altCode})` : `mutate(box, ${code1})`}
${callRoute(`act(${actParams})`)}
`;
    return { "main.py": body };
  }

  if (pattern === "stored-callback") {
    const actParams = helperKind === "set" ? "response" : "";
    const body = `${fastapiImports}${toolkitLine}
app = FastAPI()
current = ${code1}


def set_alt():
    global current
    current = ${altCode}


def set_second():
    global current
    current = ${code2}


def act(${actParams}):
    ${applyCode("current")}


@app.get("/r1")
def r1(${routeParam}):
    later(set_alt)
    check()
${callRoute(`act(${actParams})`)}


@app.get("/r2")
def r2(${routeParam}):
    set_second()
${callRoute(`act(${actParams})`)}
`;
    return { "main.py": body };
  }

  const actParams = helperKind === "set" ? "response, code" : "code";
  const passArgs = (expr: string) =>
    helperKind === "set" ? `response, ${expr}` : expr;
  const branchBlock =
    pattern === "branch"
      ? `    if flag():\n        ${applyCode(String(altCode))}\n        return\n`
      : "";
  const body = `${fastapiImports}${toolkitLine}
app = FastAPI()


def act(${actParams}):
${branchBlock}    ${applyCode("code")}


@app.get("/r1")
def r1(${routeParam}):
${callRoute(`act(${passArgs(String(code1))})`)}


@app.get("/r2")
def r2(${routeParam}):
${callRoute(`act(${passArgs(String(code2))})`)}
`;
  return { "main.py": body };
}

function writeRails(spec: StatusSpec): Files {
  const { helperKind, pattern, code1, code2, altCode, hasBranch } = spec;
  const routes = `Rails.application.routes.draw do\n  get "/r1", to: "items#r1"\n  get "/r2", to: "items#r2"\nend\n`;

  if (pattern === "double-set") {
    const controller = `class ItemsController < ApplicationController
  def r1
    set_first(${code1})
    set_second(${altCode})
    render json: { ok: true }
  end

  def r2
    set_first(${code2})
    ${hasBranch ? `set_second(${altCode}) if Toolkit.flag` : `set_second(${code1})`}
    render json: { ok: true }
  end

  private

  def set_first(code)
    response.status = code
  end

  def set_second(code)
    response.status = code
  end
end
`;
    return {
      "config/routes.rb": routes,
      "app/controllers/items_controller.rb": controller,
    };
  }

  const errorClass =
    helperKind === "raise"
      ? `class StatusError < StandardError
  attr_reader :status

  def initialize(status)
    @status = status
    super("status")
  end
end

`
      : "";

  const applyCode = (expr: string): string => {
    if (helperKind === "send") {
      return `render json: { ok: true }, status: ${expr}`;
    }
    if (helperKind === "set") {
      return `response.status = ${expr}`;
    }
    return `raise StatusError.new(${expr})`;
  };

  const finishAction = (call: string): string => {
    if (helperKind === "send") {
      return `    ${call}`;
    }
    if (helperKind === "set") {
      return `    ${call}\n    render json: { ok: true }`;
    }
    return [
      `    ${call}`,
      `    render json: { ok: true }, status: ${altCode}`,
      "  rescue StatusError => err",
      "    render json: { ok: false }, status: err.status",
    ].join("\n");
  };

  if (pattern === "shared-object") {
    const controller = `${errorClass}class ItemsController < ApplicationController
  def r1
    @state = { code: ${code1} }
    set_code(${altCode})
${finishAction("act")}
  end

  def r2
    @state = { code: ${code1} }
    ${hasBranch ? `set_code(${code2}) if Toolkit.flag` : `set_code(${code2})`}
${finishAction("act")}
  end

  private

  def set_code(next_code)
    @state[:code] = next_code
  end

  def act
    ${applyCode("@state[:code]")}
  end
end
`;
    return {
      "config/routes.rb": routes,
      "app/controllers/items_controller.rb": controller,
    };
  }

  if (pattern === "mutated-param") {
    const controller = `${errorClass}class ItemsController < ApplicationController
  def r1
    box = { code: ${code1} }
    mutate(box, ${altCode})
${finishAction("act(box)")}
  end

  def r2
    box = { code: ${code2} }
    ${hasBranch ? `mutate(box, ${altCode}) if Toolkit.flag` : `mutate(box, ${code1})`}
${finishAction("act(box)")}
  end

  private

  def mutate(box, next_code)
    box[:code] = next_code
  end

  def act(box)
    ${applyCode("box[:code]")}
  end
end
`;
    return {
      "config/routes.rb": routes,
      "app/controllers/items_controller.rb": controller,
    };
  }

  if (pattern === "stored-callback") {
    const controller = `${errorClass}class ItemsController < ApplicationController
  def r1
    @current = ${code1}
    Toolkit.later { @current = ${altCode} }
    Toolkit.check
${finishAction("act")}
  end

  def r2
    @current = ${code2}
${finishAction("act")}
  end

  private

  def act
    ${applyCode("@current")}
  end
end
`;
    return {
      "config/routes.rb": routes,
      "app/controllers/items_controller.rb": controller,
    };
  }

  const branchBlock =
    pattern === "branch"
      ? `    if Toolkit.flag\n      ${applyCode(String(altCode))}\n      return\n    end\n`
      : "";
  const controller = `${errorClass}class ItemsController < ApplicationController
  def r1
${finishAction(`act(${code1})`)}
  end

  def r2
${finishAction(`act(${code2})`)}
  end

  private

  def act(code)
${branchBlock}    ${applyCode("code")}
  end
end
`;
  return {
    "config/routes.rb": routes,
    "app/controllers/items_controller.rb": controller,
  };
}

export function randomStatusProgram(
  seed: number,
  language: LanguageName,
): Files {
  const spec = makeSpec(seed);
  if (language === "javascript") {
    return writeExpress(spec);
  }
  if (language === "python") {
    return writeFastApi(spec);
  }
  return writeRails(spec);
}
