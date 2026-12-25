export const typeDefs = `#graphql
  type Order {
    id: ID!
    note: String
  }

  type Refund {
    id: ID!
    reason: String!
  }

  type Ghost {
    id: ID!
  }

  union SearchResult = Order | Refund

  type Query {
    coupon(code: String!): String
    order(id: ID!): Order
    search(id: ID!): SearchResult
  }
`;
