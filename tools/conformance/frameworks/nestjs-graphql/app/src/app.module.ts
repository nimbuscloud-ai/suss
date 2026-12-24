import { ApolloDriver, type ApolloDriverConfig } from "@nestjs/apollo";
import { Module } from "@nestjs/common";
import { GraphQLModule } from "@nestjs/graphql";

import { DeskResolver } from "./desk.resolver";
import { ExhibitsResolver } from "./exhibits.resolver";
import { PassesResolver } from "./passes.resolver";
import { StaffGuard } from "./staff.guard";
import { StoreService } from "./store.service";

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      context: ({ req }: { req: unknown }) => ({ req }),
    }),
  ],
  providers: [
    StoreService,
    StaffGuard,
    DeskResolver,
    ExhibitsResolver,
    PassesResolver,
  ],
})
export class AppModule {}
