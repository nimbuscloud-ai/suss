import { ApolloClient, gql, HttpLink, InMemoryCache } from "@apollo/client";

const client = new ApolloClient({
  link: new HttpLink({ uri: "http://127.0.0.1:18768/graphql" }),
  cache: new InMemoryCache(),
});

const GET_ORDER = gql`
  query GetOrder {
    order {
      id
      total
    }
  }
`;

const CREATE_ORDER = gql`
  mutation CreateOrder {
    createOrder {
      id
      status
    }
  }
`;

async function runOp(kind: "query" | "mutation", doc: typeof GET_ORDER) {
  if (kind === "mutation") {
    return client.mutate({ mutation: doc });
  }
  return client.query({ query: doc });
}

export async function loadOrder() {
  return runOp("query", GET_ORDER);
}

export async function createOrder() {
  return runOp("mutation", CREATE_ORDER);
}
