import { GraphQLError } from "graphql";

export function buildDeskQueries() {
  return {
    deskHours(_parent: unknown, args: { desk: string }): string {
      if (args.desk === "closed") {
        throw new GraphQLError("Desk is closed");
      }
      return "09:00 to 17:00";
    },
  };
}
