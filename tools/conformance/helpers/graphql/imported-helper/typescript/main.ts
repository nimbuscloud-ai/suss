import { gql } from "@apollo/client";

import { runQuery } from "./helper.js";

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

export async function orders() {
  return runQuery(GET_ORDER);
}

export async function users() {
  return runQuery(GET_USER);
}
