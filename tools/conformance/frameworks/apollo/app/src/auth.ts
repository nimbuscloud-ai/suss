import { GraphQLError } from "graphql";

export interface MuseumContext {
  staffToken: string | null;
}

export function requireStaff(context: MuseumContext): void {
  if (context.staffToken !== "curator-secret") {
    throw new GraphQLError("Staff token required");
  }
}
