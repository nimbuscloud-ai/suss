import { createServer, type IncomingMessage } from "node:http";

import { ApolloServer, HeaderMap } from "@apollo/server";
import {
  defaultFieldResolver,
  type GraphQLSchema,
  isObjectType,
} from "graphql";

import { billingResolvers } from "./billing.js";
import { catalogResolvers } from "./catalog.js";
import { crudResolvers } from "./crud.js";
import { typeDefs } from "./schema.js";

let runningSchema: GraphQLSchema | null = null;

// Apollo accepts an array of resolver maps from separate files.
const server = new ApolloServer({
  typeDefs,
  resolvers: [catalogResolvers, billingResolvers, crudResolvers],
  plugins: [
    {
      async serverWillStart({ schema }) {
        runningSchema = schema;
      },
    },
  ],
});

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
      const hasResolve =
        typeof field.resolve === "function" &&
        field.resolve !== defaultFieldResolver;
      if (hasResolve) {
        found.push(`${typeName}.${fieldName}`);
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

  for (const [key, value] of result.headers) {
    res.setHeader(key, value);
  }
  res.statusCode = result.status ?? 200;
  if (result.body.kind === "complete") {
    res.end(result.body.string);
    return;
  }
  for await (const chunk of result.body.asyncIterator) {
    res.write(chunk);
  }
  res.end();
}).listen(Number(process.env.PORT), "127.0.0.1");
