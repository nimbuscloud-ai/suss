import { ApolloClient, HttpLink, InMemoryCache } from "@apollo/client";

import type { DocumentNode } from "@apollo/client";

const client = new ApolloClient({
  link: new HttpLink({ uri: "http://127.0.0.1:18768/graphql" }),
  cache: new InMemoryCache(),
});

export async function runQuery(doc: DocumentNode) {
  return client.query({ query: doc });
}
