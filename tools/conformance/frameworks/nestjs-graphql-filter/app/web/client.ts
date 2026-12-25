import { ApolloClient, gql, HttpLink, InMemoryCache } from "@apollo/client";

const client = new ApolloClient({
  link: new HttpLink({ uri: "/graphql" }),
  cache: new InMemoryCache(),
});

const GET_TICKET = gql`
  query GetTicket {
    ticket
  }
`;

const GET_REFUND = gql`
  query GetRefund {
    refund
  }
`;

export function getTicket() {
  return client.query({ query: GET_TICKET });
}

export function getRefund() {
  return client.query({ query: GET_REFUND });
}
