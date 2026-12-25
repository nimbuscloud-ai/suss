export const typeDefs = `#graphql
  type RecordItem {
    id: ID!
    label: String!
  }

  type Query {
    catalog: [String!]!
    invoice(id: ID!): String
    order(id: ID!): RecordItem
    orders: [RecordItem!]!
    user(id: ID!): RecordItem
    users: [RecordItem!]!
  }
`;
