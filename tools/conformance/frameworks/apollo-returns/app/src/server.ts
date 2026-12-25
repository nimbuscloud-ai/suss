import { createServer, type IncomingMessage } from "node:http";

import { ApolloServer, HeaderMap } from "@apollo/server";
import {
  defaultFieldResolver,
  type GraphQLSchema,
  isObjectType,
} from "graphql";

import { resolvers } from "./resolvers.js";
import { typeDefs } from "./schema.js";

let runningSchema: GraphQLSchema | null = null;

const server = new ApolloServer({
  typeDefs,
  resolvers,
  plugins: [
    {
      async serverWillStart({ schema }) {
        runningSchema = schema;
      },
    },
  ],
});

const DEFAULT_PARENT_FIELDS = new Set(["Order.note"]);

function ownResolversOf(schema: GraphQLSchema | null): string[] {
  if (schema === null) {
    return [];
  }
  const found: string[] = [];
  for (const [typeName, namedType] of Object.entries(schema.getTypeMap())) {
    if (typeName.startsWith("__") || !isObjectType(namedType)) {
      continue;
    }
    for (const [fieldName, field] of Object.entries(namedType.getFields())) {
      const key = `${typeName}.${fieldName}`;
      const hasResolve =
        typeof field.resolve === "function" &&
        field.resolve !== defaultFieldResolver;
      const hasSubscribe = typeof field.subscribe === "function";
      if (hasResolve || hasSubscribe || DEFAULT_PARENT_FIELDS.has(key)) {
        found.push(key);
      }
    }
  }
  return found.sort();
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw === "" ? undefined : JSON.parse(raw);
}

await server.start();

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/__suss_resolvers") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ resolvers: ownResolversOf(runningSchema) }));
    return;
  }

  const headers = new HeaderMap();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value !== undefined) {
      headers.set(key, Array.isArray(value) ? value.join(", ") : value);
    }
  }

  const result = await server.executeHTTPGraphQLRequest({
    httpGraphQLRequest: {
      method: req.method ?? "POST",
      headers,
      search: url.search,
      body: await readBody(req),
    },
    context: async () => ({}),
  });

  res.statusCode = result.status ?? 200;
  for (const [key, value] of result.headers) {
    res.setHeader(key, value);
  }
  if (result.body.kind === "complete") {
    res.end(result.body.string);
    return;
  }
  for await (const chunk of result.body.asyncIterator) {
    res.write(chunk);
  }
  res.end();
}).listen(Number(process.env.PORT), "127.0.0.1");
