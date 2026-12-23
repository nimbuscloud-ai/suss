import { clearTemplateCache } from "@suss/framework-aws-lambda";
import awsLambdaFramework from "@suss/packs/aws-lambda";

import { packageFiles } from "../../library.js";
import { typescriptReaderOnDisk } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";
import { ROUTE_ORDER } from "./order.js";

import type { Import, Language } from "../../language.js";
import type { Parts } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";

const TEMPLATE = `Transform: AWS::Serverless-2016-10-31
Resources:
  Items:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: app
      Handler: index.handler
      Runtime: nodejs22.x
      Events:
        List:
          Type: HttpApi
          Properties: { Method: GET, Path: /items }
`;

const LIBRARY = {
  ...packageFiles(
    "aws-lambda",
    `
export interface APIGatewayProxyEventV2 { headers: Record<string, string | undefined>; queryStringParameters?: Record<string, string | undefined>; }
export interface APIGatewayProxyStructuredResultV2 { statusCode?: number; body?: string; }
`,
  ),
  "/template.yaml": TEMPLATE,
};

function types(...names: readonly string[]): Import[] {
  return [{ from: "aws-lambda", names, typeOnly: true }];
}

function lambdaParts(language: Language): Parts {
  const forward =
    language.name === "typescript"
      ? "(event: APIGatewayProxyEventV2)"
      : "(event)";
  return {
    language,
    library: LIBRARY,
    main: "index",
    order: ROUTE_ORDER,
    objects: {
      request: {
        kind: "given",
        ref: "event",
        type: "APIGatewayProxyEventV2",
        typeImports: types("APIGatewayProxyEventV2"),
        usage: {
          inside: "handler",
          use: (event) => `${event}.queryStringParameters?.id`,
          gives: "a value",
        },
      },
      response: {
        kind: "made",
        madeIn: "handler",
        name: "noId",
        value: `{ statusCode: 400, body: JSON.stringify({ error: "no id" }) }`,
        imports: [],
        type: "APIGatewayProxyStructuredResultV2",
        typeImports: types("APIGatewayProxyStructuredResultV2"),
      },
      handler: {
        kind: "function",
        name: "items",
        imports: types("APIGatewayProxyEventV2"),
        type: "(event: APIGatewayProxyEventV2) => Promise<unknown>",
        typeImports: types("APIGatewayProxyEventV2"),
        func: {
          isAsync: true,
          parameters: [{ name: "event", type: "APIGatewayProxyEventV2" }],
          body: ({ use }) => `if (!${use.request}) {
  return ${use.response};
}
return { statusCode: 200, body: JSON.stringify({ id: 1 }) };`,
        },
        wrapped: `return ${forward} => other(event);`,
        wrappedImports: types("APIGatewayProxyEventV2"),
      },
    },
    uses: [{ kind: "export", object: "handler", as: "handler" }],
  };
}

export function lambdaSeed(language: Language): ProgramSeed {
  return {
    pack: "aws-lambda",
    parts: lambdaParts(language),
    read: (program) => {
      clearTemplateCache();
      return typescriptReaderOnDisk(() => [awsLambdaFramework()])(program);
    },
    ...comparedAsRoute("200", "400"),
  };
}
