export const typeDefs = `#graphql
  type Curator {
    id: ID!
    name: String!
  }

  type Exhibit {
    id: ID!
    title: String!
    wing: String!
    curatorId: ID
    closed: Boolean!
    curator: Curator
    gallery(floor: Int): String!
  }

  type Pass {
    id: ID!
    exhibitId: ID!
    visitor: String!
  }

  type Query {
    exhibits(wing: String): [Exhibit!]!
    exhibit(id: ID!): Exhibit
    curatorNote(exhibitId: ID!): String
    deskHours(desk: String!): String!
  }

  type Mutation {
    reservePass(exhibitId: ID!, visitor: String!): Pass!
  }

  type Subscription {
    exhibitUpdated(wing: String): Exhibit!
  }
`;
