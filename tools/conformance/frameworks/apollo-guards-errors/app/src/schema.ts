export const typeDefs = `#graphql
  type Order {
    id: ID!
    total: Int!
  }

  type Query {
    account: String
    order(id: ID!): Order
    shopName: String!
    checkCoupon(code: String!): String
  }
`;
