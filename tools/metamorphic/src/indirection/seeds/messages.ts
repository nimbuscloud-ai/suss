/** A function each framework calls for a message, with no HTTP route in front of it. */

import { clearTemplateCache } from "@suss/framework-aws-lambda";
import awsLambdaPython from "@suss/packs/aws-lambda-python";
import awsLambdaRuby from "@suss/packs/aws-lambda-ruby";
import nestjsMicroservicesFramework from "@suss/packs/nestjs-microservices";

import { indented, lines, python, ruby, typescript } from "../language.js";
import { packageFiles } from "../library.js";
import { pythonReader, rubyReader, typescriptReader } from "../readers.js";
import { comparedAsUnits } from "../units.js";
import { PYTHON_PACKAGE } from "./call.js";

import type { ByHandObject } from "../parts.js";
import type { ProgramSeed } from "../seed.js";

const PLACED = "{ id?: string }";

const nestjsMicroservicesSeed: ProgramSeed = {
  pack: "nestjs-microservices",
  read: typescriptReader(() => [nestjsMicroservicesFramework()]),
  ...comparedAsUnits("consumer"),
  parts: {
    language: typescript,
    library: {
      ...packageFiles(
        "@nestjs/common",
        `
export declare function Controller(prefix?: string): ClassDecorator;
export declare function Module(options: { controllers?: unknown[] }): ClassDecorator;
`,
      ),
      ...packageFiles(
        "@nestjs/microservices",
        `
export declare function EventPattern(pattern?: string): MethodDecorator;
export declare function Payload(field?: string): ParameterDecorator;
`,
      ),
    },
    main: "orders",
    order: ["handler", "wiring"],
    objects: {
      handler: {
        kind: "custom",
        name: "OrdersController",
        imports: [
          { from: "@nestjs/common", names: ["Controller"] },
          { from: "@nestjs/microservices", names: ["EventPattern", "Payload"] },
        ],
        text: ({ use }, name, inside) => `@Controller()
class ${name} {
  @EventPattern("order.placed")
  placed(@Payload() data: ${PLACED}) {
    ${[...inside, `if (!${use.event}) {`].join("\n    ")}
      throw new Error("no id");
    }
    return data.id;
  }
}`,
      },
      event: {
        kind: "given",
        ref: "data",
        type: PLACED,
        usage: {
          inside: "handler",
          use: (data) => `${data}.id`,
          gives: "a value",
        },
      },
    },
    fixed: {
      wiring: {
        kind: "custom",
        name: "OrdersModule",
        imports: [{ from: "@nestjs/common", names: ["Module"] }],
        text: ({ ref }, name) =>
          `@Module({ controllers: [${ref.handler}] })\nexport class ${name} {}`,
      },
    },
    uses: [],
  },
};

function queueTemplate(runtime: string, handler: string): string {
  return `Transform: AWS::Serverless-2016-10-31
Resources:
  Orders:
    Type: AWS::SQS::Queue
  Placed:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: .
      Handler: ${handler}
      Runtime: ${runtime}
      Events:
        Message:
          Type: SQS
          Properties: { Queue: !GetAtt Orders.Arn }
`;
}

const pythonLambdaRead = pythonReader(() => [awsLambdaPython()]);

const lambdaPythonSeed: ProgramSeed = {
  pack: "aws-lambda-python",
  read: (program) => {
    clearTemplateCache();
    return pythonLambdaRead(program);
  },
  ...comparedAsUnits("handler"),
  parts: {
    language: python,
    library: {
      ...PYTHON_PACKAGE,
      "template.yaml": queueTemplate("python3.13", "app.index.handler"),
    },
    main: "index",
    order: ["handler"],
    objects: {
      handler: {
        kind: "function",
        name: "placed",
        imports: [],
        type: "Callable[[dict, object], dict]",
        typeImports: [{ from: "collections.abc", names: ["Callable"] }],
        func: {
          parameters: [
            { name: "event", type: "dict" },
            { name: "context", type: "object" },
          ],
          body: ({ use }) => `if not ${use.event}:
    return None
return {"batchItemFailures": []}`,
        },
        wrapped: "return lambda event, context: other(event, context)",
      },
      event: {
        kind: "given",
        ref: "event",
        type: "dict",
        usage: {
          inside: "handler",
          use: (event) => `${event}["Records"]`,
          gives: "a value",
          method: {
            name: "get",
            use: (get) => `${get}("Records")`,
          },
        },
      },
    },
    uses: [{ kind: "export", object: "handler", as: "handler" }],
  },
};

const RUBY_PARAMETERS = "(event:, context:)";

function rubyBody(records: string): string {
  return `return unless ${records}
{ batchItemFailures: [] }`;
}

function rubyHandler(name: string, body = rubyBody(`event["Records"]`)) {
  return `def ${name}${RUBY_PARAMETERS}\n${indented(body, "  ")}\nend`;
}

const RUBY_LAMBDA = `->${RUBY_PARAMETERS} {\n${indented(rubyBody(`event["Records"]`), "  ")}\n}`;

/** Lambda calls a method of the file by its name, so these are the ways to give the file one. */
const RUBY_HANDLER: ByHandObject = {
  kind: "by hand",
  ref: "",
  forms: {
    "another name": { ref: `${rubyHandler("placed")}\n\nalias handler placed` },
    "another file": {
      ref: `require_relative "placed"`,
      files: { placed: { imports: [], text: rubyHandler("handler") } },
    },
    "a re-export": {
      ref: `require_relative "shared"`,
      files: {
        placed: { imports: [], text: rubyHandler("handler") },
        shared: { imports: [], text: `require_relative "placed"` },
      },
    },
    "a field of an object": {
      ref: `HELD = { placed: ${RUBY_LAMBDA} }.freeze\n\ndefine_method(:handler, &HELD[:placed])`,
    },
    "a parameter of a helper": {
      ref: `def register(other)\n  self.class.define_method(:handler, &other)\nend\n\nregister(${RUBY_LAMBDA})`,
    },
    "the return value of a function": {
      ref: `def make\n${indented(RUBY_LAMBDA, "  ")}\nend\n\ndefine_method(:handler, &make)`,
    },
    "a bound method": {
      ref: `${rubyHandler("placed")}\n\ndefine_method(:handler, method(:placed))`,
    },
  },
};

const rubyLambdaRead = rubyReader(() => [awsLambdaRuby()]);

const lambdaRubySeed: ProgramSeed = {
  pack: "aws-lambda-ruby",
  read: (program) => {
    clearTemplateCache();
    return rubyLambdaRead(program);
  },
  ...comparedAsUnits("handler"),
  parts: {
    language: ruby,
    library: { "template.yaml": queueTemplate("ruby3.4", "app/index.handler") },
    main: "index",
    order: ["file"],
    objects: {
      handler: RUBY_HANDLER,
      event: {
        kind: "given",
        ref: "event",
        usage: {
          inside: "file",
          use: (event) => `${event}["Records"]`,
          gives: "a value",
          method: {
            name: "get",
            use: (get) => `${get}("Records")`,
            bound: (event) => `${event}.method(:[])`,
          },
        },
      },
    },
    fixed: {
      file: {
        kind: "custom",
        name: "handler",
        imports: [],
        text: ({ ref, use }, name, inside) =>
          ref.handler ||
          rubyHandler(name, lines(...inside, rubyBody(use.event ?? ""))),
      },
    },
    uses: [],
  },
};

export const MESSAGE_SEEDS = [
  nestjsMicroservicesSeed,
  lambdaPythonSeed,
  lambdaRubySeed,
];
