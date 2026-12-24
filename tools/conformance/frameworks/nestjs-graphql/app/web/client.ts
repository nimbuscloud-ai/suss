import { ApolloClient, gql, HttpLink, InMemoryCache } from "@apollo/client";

const client = new ApolloClient({
  link: new HttpLink({ uri: "/graphql" }),
  cache: new InMemoryCache(),
});

const LIST_EXHIBITS = gql`
  query ListExhibits($wing: String) {
    exhibits(wing: $wing) {
      id
      title
      wing
      curator {
        id
        name
      }
    }
  }
`;

const GET_EXHIBIT = gql`
  query GetExhibit($id: ID!, $floor: Int) {
    exhibit(id: $id) {
      id
      title
      curator {
        id
        name
      }
      gallery(floor: $floor)
    }
  }
`;

const GET_CURATOR_NOTE = gql`
  query GetCuratorNote($exhibitId: ID!) {
    curatorNote(exhibitId: $exhibitId)
  }
`;

const GET_DESK_HOURS = gql`
  query GetDeskHours($desk: String!) {
    deskHours(desk: $desk)
  }
`;

const RESERVE_PASS = gql`
  mutation ReservePass($input: ReservePassInput!) {
    reservePass(input: $input) {
      id
      exhibitId
      visitor
    }
  }
`;

const ARCHIVE_EXHIBIT = gql`
  mutation ArchiveExhibit($id: ID!) {
    archiveExhibit(id: $id)
  }
`;

export async function loadExhibits(wing?: string) {
  return client.query({ query: LIST_EXHIBITS, variables: { wing } });
}

export async function loadExhibit(id: string, floor?: number) {
  return client.query({ query: GET_EXHIBIT, variables: { id, floor } });
}

export async function loadCuratorNote(exhibitId: string) {
  return client.query({ query: GET_CURATOR_NOTE, variables: { exhibitId } });
}

export async function loadDeskHours(desk: string) {
  return client.query({ query: GET_DESK_HOURS, variables: { desk } });
}

export async function submitReservation(exhibitId: string, visitor: string) {
  return client.mutate({
    mutation: RESERVE_PASS,
    variables: { input: { exhibitId, visitor } },
  });
}

export async function submitArchive(id: string) {
  return client.mutate({
    mutation: ARCHIVE_EXHIBIT,
    variables: { id },
  });
}
