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

async function runQuery(opts: { doc: typeof GET_ORDER }) {
  return client.query({ query: opts.doc });
}

export async function orders() {
  return runQuery({ doc: GET_ORDER });
}

export async function users() {
  return runQuery({ doc: GET_USER });
}
