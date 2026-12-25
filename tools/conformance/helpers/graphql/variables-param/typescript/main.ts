import { ApolloClient, gql, HttpLink, InMemoryCache } from "@apollo/client";

const client = new ApolloClient({
  link: new HttpLink({ uri: "http://127.0.0.1:18768/graphql" }),
  cache: new InMemoryCache(),
});

const GET_ORDER = gql`
  query GetOrder($id: ID!) {
    order(id: $id) {
      id
      total
    }
  }
`;

const GET_USER = gql`
  query GetUser($email: String!) {
    user(email: $email) {
      id
      email
    }
  }
`;

async function runQuery(
  doc: typeof GET_ORDER,
  variables: Record<string, unknown>,
) {
  return client.query({ query: doc, variables });
}

export async function orders() {
  return runQuery(GET_ORDER, { id: "ord-1" });
}

export async function users() {
  return runQuery(GET_USER, { email: "a@example.com" });
}
