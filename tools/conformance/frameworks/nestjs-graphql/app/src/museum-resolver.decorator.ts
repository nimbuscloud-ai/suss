import { Resolver } from "@nestjs/graphql";

export function MuseumResolver(): ClassDecorator {
  return Resolver();
}
