import { ApolloDriver, type ApolloDriverConfig } from "@nestjs/apollo";
import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { GraphQLModule } from "@nestjs/graphql";

import { SoldOutFilter } from "./errors";
import { TicketsResolver } from "./tickets.resolver";

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
    }),
  ],
  providers: [
    TicketsResolver,
    { provide: APP_FILTER, useClass: SoldOutFilter },
  ],
})
export class AppModule {}
