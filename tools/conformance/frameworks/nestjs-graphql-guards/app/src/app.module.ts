import { ApolloDriver, type ApolloDriverConfig } from "@nestjs/apollo";
import { Module } from "@nestjs/common";
import { GraphQLModule } from "@nestjs/graphql";

import { AdminResolver } from "./admin.resolver";
import { AuthGuard } from "./auth.guard";
import { CatalogResolver } from "./catalog.resolver";

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      context: ({ req }: { req: unknown }) => ({ req }),
    }),
  ],
  providers: [AuthGuard, CatalogResolver, AdminResolver],
})
export class AppModule {}
