import "reflect-metadata";

import { ModulesContainer, NestFactory } from "@nestjs/core";
import { GraphQLSchemaHost } from "@nestjs/graphql";
import { type GraphQLSchema, isObjectType } from "graphql";

import { AppModule } from "./app.module";

function resolversExplorerOf(container: ModulesContainer): {
  explore: () => Record<string, Record<string, unknown>>;
} {
  for (const mod of container.values()) {
    for (const wrapper of mod.providers.values()) {
      const instance = wrapper.instance as
        | { explore?: unknown; constructor?: { name?: string } }
        | undefined;
      if (
        instance &&
        instance.constructor?.name === "ResolversExplorerService" &&
        typeof instance.explore === "function"
      ) {
        return instance as {
          explore: () => Record<string, Record<string, unknown>>;
        };
      }
    }
  }
  throw new Error("ResolversExplorerService not found in NestJS container");
}

function ownResolversOf(
  schema: GraphQLSchema,
  explored: Record<string, Record<string, unknown>>,
): string[] {
  const found: string[] = [];
  for (const [typeName, namedType] of Object.entries(schema.getTypeMap())) {
    if (typeName.startsWith("__") || !isObjectType(namedType)) {
      continue;
    }
    const typeResolvers = explored[typeName];
    if (typeResolvers === undefined || typeof typeResolvers !== "object") {
      continue;
    }
    for (const fieldName of Object.keys(namedType.getFields())) {
      if (fieldName in typeResolvers) {
        found.push(`${typeName}.${fieldName}`);
      }
    }
  }
  return found.sort();
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: ["error", "warn"],
  });
  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.get(
    "/__suss_resolvers",
    (_req: unknown, res: { json: (body: unknown) => void }) => {
      const { schema } = app.get(GraphQLSchemaHost);
      const explorer = resolversExplorerOf(app.get(ModulesContainer));
      res.json({
        resolvers: ownResolversOf(
          schema,
          explorer.explore() as Record<string, Record<string, unknown>>,
        ),
      });
    },
  );
  await app.listen(Number(process.env.PORT), "127.0.0.1");
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
