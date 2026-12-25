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

const GET_USER = gql`
  query GetUser {
    user {
      id
      email
    }
  }
`;

const GET_OVERRIDE = gql`
  query GetOverride {
    override {
      id
      status
    }
  }
`;

async function runQuery(doc: typeof GET_ORDER) {
  let effective = doc;
  effective = GET_OVERRIDE;
  return client.query({ query: effective });
}

export async function orders() {
  return runQuery(GET_ORDER);
}

export async function users() {
  return runQuery(GET_USER);
}
