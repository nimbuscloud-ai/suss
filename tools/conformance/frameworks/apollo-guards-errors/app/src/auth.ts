import { GraphQLError } from "graphql";

export interface ShopContext {
  user: string | null;
}

export function signedIn<Parent, Args, Result>(
  resolver: (parent: Parent, args: Args, context: ShopContext) => Result,
): (parent: Parent, args: Args, context: ShopContext) => Result {
  return (parent, args, context) => {
    if (context.user === null) {
      throw new GraphQLError("Sign in required");
    }
    return resolver(parent, args, context);
  };
}
