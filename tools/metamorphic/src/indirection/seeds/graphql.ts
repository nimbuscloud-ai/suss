/** A GraphQL field served by each server a pack reads, and an operation sent by Apollo's client. */

import path from "node:path";

import apolloFramework from "@suss/packs/apollo";
import apolloClientPack from "@suss/packs/apollo-client";
import graphqlRubyFramework from "@suss/packs/graphql-ruby";
import nestjsGraphqlFramework from "@suss/packs/nestjs-graphql";

import { COMPARED_AS_CALL, HANDLER } from "../calls.js";
import { commonjs, indented, lines, ruby, typescript } from "../language.js";
import { packageFiles } from "../library.js";
import { CALL_READERS, rubyReader, typescriptReader } from "../readers.js";
import { comparedAsUnits } from "../units.js";
import { methodForms, rubyMethod } from "./rubyMethods.js";

import type { Import, Language } from "../language.js";
import type { ProgramSeed } from "../seed.js";

const VIEWER = "{ viewer: string | null }";

function apolloSeed(language: Language): ProgramSeed {
  return {
    pack: "apollo",
    read: typescriptReader(() => [apolloFramework()]),
    ...comparedAsUnits("resolver"),
    parts: {
      language,
      library: packageFiles(
        "@apollo/server",
        "export declare class ApolloServer { constructor(options: { typeDefs: string; resolvers: unknown }); }",
      ),
      main: "server",
      order: ["handler", "resolvers"],
      objects: {
        resolvers: {
          kind: "custom",
          name: "resolvers",
          imports: [],
          type: "Record<string, unknown>",
          needs: ["handler"],
          text: ({ ref }, name) =>
            `const ${name} = { Query: { order: ${ref.handler} } };`,
        },
        handler: {
          kind: "function",
          name: "findOrder",
          imports: [],
          type: `(parent: unknown, args: { id: string }, context: ${VIEWER}) => unknown`,
          func: {
            parameters: [
              { name: "_parent", type: "unknown" },
              { name: "args", type: "{ id: string }" },
              { name: "context", type: VIEWER },
            ],
            body: ({ use }) => `if (!${use.context}) {
  throw new Error("no viewer");
}
return { id: args.id };`,
          },
          wrapped:
            language.name === "typescript"
              ? `return (parent: unknown, args: { id: string }, context: ${VIEWER}) => other(parent, args, context);`
              : "return (parent, args, context) => other(parent, args, context);",
        },
        context: {
          kind: "given",
          ref: "context",
          name: "request",
          type: VIEWER,
          usage: {
            inside: "handler",
            use: (context) => `${context}.viewer`,
            gives: "a value",
          },
        },
      },
      uses: [
        {
          kind: "statement",
          imports: [{ from: "@apollo/server", names: ["ApolloServer"] }],
          text: ({ ref }) =>
            language.exported(
              "server",
              `const server = new ApolloServer({
  typeDefs: "type Order { id: ID! } type Query { order(id: ID!): Order }",
  resolvers: ${ref.resolvers},
});`,
            ),
        },
      ],
    },
  };
}

const NEST_GRAPHQL: Import = {
  from: "@nestjs/graphql",
  names: ["Args", "Context", "Query", "Resolver"],
};

const nestjsGraphqlSeed: ProgramSeed = {
  pack: "nestjs-graphql",
  read: typescriptReader(() => [nestjsGraphqlFramework()]),
  ...comparedAsUnits("resolver"),
  parts: {
    language: typescript,
    library: {
      ...packageFiles(
        "@nestjs/common",
        "export declare function Module(options: { providers?: unknown[] }): ClassDecorator;",
      ),
      ...packageFiles(
        "@nestjs/graphql",
        `
export declare function Resolver(of?: () => unknown): ClassDecorator;
export declare function Query(returns?: () => unknown): MethodDecorator;
export declare function Args(name?: string): ParameterDecorator;
export declare function Context(): ParameterDecorator;
`,
      ),
      "/app/order.ts": "export class Order {\n  id!: string;\n}\n",
    },
    main: "orders",
    order: ["handler", "wiring"],
    objects: {
      handler: {
        kind: "custom",
        name: "OrderResolver",
        imports: [NEST_GRAPHQL, { from: "/order", names: ["Order"] }],
        text: ({ use }, name, inside) => `@Resolver(() => Order)
class ${name} {
  @Query(() => Order)
  order(@Args("id") id: string, @Context() context: ${VIEWER}) {
    ${[...inside, `if (!${use.context}) {`].join("\n    ")}
      throw new Error("no viewer");
    }
    return { id };
  }
}`,
      },
      context: {
        kind: "given",
        ref: "context",
        name: "request",
        type: VIEWER,
        usage: {
          inside: "handler",
          use: (context) => `${context}.viewer`,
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
          `@Module({ providers: [${ref.handler}] })\nexport class ${name} {}`,
      },
    },
    uses: [],
  },
};

function orderField(viewer: string): string {
  return `raise GraphQL::ExecutionError, "no viewer" unless ${viewer}
{ id: id }`;
}

const graphqlRubySeed: ProgramSeed = {
  pack: "graphql-ruby",
  read: rubyReader((root) => [
    graphqlRubyFramework({ root: path.join(root, "app/graphql") }),
  ]),
  ...comparedAsUnits("resolver"),
  parts: {
    language: ruby,
    library: {
      "app/graphql/types/base_object.rb":
        "module Types\n  class BaseObject < GraphQL::Schema::Object\n  end\nend\n",
      "app/graphql/types/order_type.rb":
        "module Types\n  class OrderType < Types::BaseObject\n    field :id, ID, null: false\n  end\nend\n",
    },
    main: "graphql/types/query_type",
    order: ["type"],
    objects: {
      handler: {
        kind: "by hand",
        ref: "",
        forms: methodForms({
          name: "order",
          parameters: "id:",
          body: orderField("context[:viewer]"),
          folder: "graphql",
        }),
      },
      context: {
        kind: "given",
        ref: "context",
        name: "request",
        usage: {
          inside: "type",
          use: (context) => `${context}[:viewer]`,
          gives: "a value",
          method: {
            name: "get",
            use: (get) => `${get}(:viewer)`,
            bound: (context) => `${context}.method(:[])`,
          },
        },
      },
    },
    fixed: {
      type: {
        kind: "custom",
        name: "QueryType",
        imports: [],
        text: ({ ref, use }, name, inside) => {
          const body = lines(...inside, orderField(use.context ?? ""));
          const resolver =
            ref.handler ||
            rubyMethod({ name: "order", parameters: "id:", body });
          return `module Types
  class ${name} < Types::BaseObject
    field :order, Types::OrderType, null: true do
      argument :id, ID, required: true
    end

${indented(resolver, "    ")}
  end
end`;
        },
      },
    },
    uses: [],
  },
};

const DOCUMENTS = `import { gql } from "@apollo/client";

export const GET_ORDER = gql\`
  query GetOrder($id: ID!) { order(id: $id) { id total } }
\`;

export const GET_USER = gql\`
  query GetUser($id: ID!) { user(id: $id) { id email } }
\`;
`;

function documents(name: string): Import[] {
  return [{ from: "/documents", names: [name] }];
}

const ID = { name: "id", type: "string" };

/** Sends three operations, one through each object, so that moving one leaves the others alone. */
const apolloClientSeed: ProgramSeed = {
  pack: "apollo-client",
  read: CALL_READERS.typescript(apolloClientPack),
  ...COMPARED_AS_CALL,
  parts: {
    language: typescript,
    library: {
      ...packageFiles(
        "@apollo/client",
        `
export interface DocumentNode { kind: "Document"; }
export declare function gql(text: TemplateStringsArray): DocumentNode;
export declare function useQuery(query: DocumentNode, options?: unknown): { data: unknown };
export declare class ApolloClient {
  constructor(options: { uri: string });
  query(options: { query: DocumentNode; variables?: unknown }): Promise<unknown>;
  mutate(options: { mutation: DocumentNode; variables?: unknown }): Promise<unknown>;
}
`,
      ),
      "/app/documents.ts": DOCUMENTS,
      "/app/account.ts": `import { ApolloClient } from "@apollo/client";

export const account = new ApolloClient({ uri: "/graphql" });
`,
    },
    main: "main",
    order: ["object", "document", "handler"],
    objects: {
      object: {
        kind: "made",
        name: "client",
        value: `new ApolloClient({ uri: "/graphql" })`,
        imports: [{ from: "@apollo/client", names: ["ApolloClient"] }],
        type: "ApolloClient",
        typeImports: [
          { from: "@apollo/client", names: ["ApolloClient"], typeOnly: true },
        ],
        usage: {
          inside: "handler",
          use: (client) =>
            `${client}.query({ query: GET_ORDER, variables: { id } })`,
          imports: documents("GET_ORDER"),
          gives: "a value",
          alsoGiven: [ID],
          method: {
            name: "query",
            use: (query) => `${query}({ query: GET_ORDER, variables: { id } })`,
          },
        },
      },
      document: {
        kind: "made",
        name: "cancelOrder",
        value:
          "gql`mutation CancelOrder($id: ID!) { cancelOrder(id: $id) { id } }`",
        imports: [{ from: "@apollo/client", names: ["gql"] }],
        type: "DocumentNode",
        typeImports: [
          { from: "@apollo/client", names: ["DocumentNode"], typeOnly: true },
        ],
        isPassedOn: true,
      },
      hook: {
        kind: "made",
        name: "query",
        madeIn: "handler",
        value: "useQuery",
        imports: [{ from: "@apollo/client", names: ["useQuery"] }],
        type: "typeof useQuery",
        typeImports: [
          { from: "@apollo/client", names: ["useQuery"], typeOnly: true },
        ],
        usage: {
          inside: "handler",
          use: (hook) => `${hook}(GET_USER, { variables: { id } })`,
          imports: documents("GET_USER"),
          gives: "a value",
          alsoGiven: [ID],
        },
      },
    },
    fixed: {
      handler: {
        kind: "function",
        name: HANDLER,
        imports: [
          { from: "@apollo/client", names: ["useQuery"] },
          { from: "/account", names: ["account"] },
        ],
        func: {
          parameters: [ID],
          isAsync: true,
          body: ({ ref, use }) => `const { data } = ${use.hook};
await account.mutate({ mutation: ${ref.document}, variables: { id } });
return [data, await ${use.object}];`,
        },
      },
    },
    uses: [{ kind: "export", object: "handler", as: HANDLER }],
  },
};

export const GRAPHQL_SEEDS = [
  apolloSeed(typescript),
  apolloSeed(commonjs),
  nestjsGraphqlSeed,
  graphqlRubySeed,
  apolloClientSeed,
];
