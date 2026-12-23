/**
 * Only for recording the responses, because API Gateway doesn't run
 * here. It reads the routes from the template, gives each function the
 * event an HTTP API sends, and responds with the status it returns.
 */

import { readFileSync } from "node:fs";
import { createServer } from "node:http";

import { parse } from "yaml";

import type { APIGatewayProxyEventV2 } from "aws-lambda";

interface ServerlessFunction {
  Properties: {
    CodeUri: string;
    Handler: string;
    Events: Record<string, { Properties: { Path: string; Method: string } }>;
  };
}

interface Route {
  method: string;
  path: RegExp;
  handler: (event: APIGatewayProxyEventV2) => Promise<{ statusCode: number }>;
}

const template = parse(readFileSync("template.yaml", "utf8"), {
  logLevel: "error",
});
const functions = Object.values(template.Resources).filter(
  (resource): resource is ServerlessFunction =>
    (resource as { Type: string }).Type === "AWS::Serverless::Function",
);

const routes: Route[] = [];
for (const { Properties: fn } of functions) {
  const [file, name = ""] = fn.Handler.split(".");
  const loaded = await import(`./${fn.CodeUri}${file}.ts`);
  for (const event of Object.values(fn.Events)) {
    const { Path, Method } = event.Properties;
    const pattern = Path.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)");
    routes.push({
      method: Method.toUpperCase(),
      path: new RegExp(`^${pattern}$`),
      handler: loaded[name],
    });
  }
}

createServer(async (request, response) => {
  const url = request.url ?? "/";
  const method = request.method ?? "GET";
  const route = routes.find(
    (one) => one.method === method && one.path.test(url),
  );
  const result = await route?.handler({
    headers: request.headers,
    pathParameters: route.path.exec(url)?.groups,
    requestContext: { http: { method, path: url } },
  } as unknown as APIGatewayProxyEventV2);
  response.statusCode = result?.statusCode ?? 404;
  response.end();
}).listen(Number(process.env.PORT));
