import { commonjs, typescript } from "./language.js";
import { BROWSER_SEEDS } from "./seeds/browser.js";
import { CLIENT_SEEDS } from "./seeds/clients.js";
import { ENVIRONMENT_SEEDS } from "./seeds/environment.js";
import { GRAPHQL_SEEDS } from "./seeds/graphql.js";
import { MESSAGE_SEEDS } from "./seeds/messages.js";
import { packageExportsSeed } from "./seeds/packages.js";
import { QUEUE_SEEDS } from "./seeds/queues.js";
import { cloudflareWorkersSeed } from "./seeds/routes/cloudflareWorkers.js";
import { expressSeed } from "./seeds/routes/express.js";
import { fastapiSeed } from "./seeds/routes/fastapi.js";
import { fastifySeed } from "./seeds/routes/fastify.js";
import { flaskRestxSeed } from "./seeds/routes/flaskRestx.js";
import { honoSeed } from "./seeds/routes/hono.js";
import { lambdaSeed } from "./seeds/routes/lambda.js";
import { nestjsSeed } from "./seeds/routes/nestjs.js";
import { nextjsSeed } from "./seeds/routes/nextjs.js";
import { railsSeed } from "./seeds/routes/rails.js";
import { reactRouterSeed } from "./seeds/routes/reactRouter.js";
import { tsRestSeed } from "./seeds/routes/tsRest.js";
import { STORE_SEEDS } from "./seeds/stores.js";

import type { ProgramSeed } from "./seed.js";

/** Every seed, by what its pack reads. The table has one part for each group. */
export const SEED_GROUPS: Readonly<Record<string, readonly ProgramSeed[]>> = {
  "HTTP servers": [
    expressSeed(typescript),
    expressSeed(commonjs),
    fastifySeed(typescript),
    fastifySeed(commonjs),
    honoSeed(typescript),
    honoSeed(commonjs),
    nestjsSeed(),
    nextjsSeed(typescript),
    nextjsSeed(commonjs),
    reactRouterSeed(),
    tsRestSeed(),
    lambdaSeed(typescript),
    lambdaSeed(commonjs),
    cloudflareWorkersSeed(),
    fastapiSeed(),
    flaskRestxSeed(),
    railsSeed(),
  ],
  "HTTP clients": CLIENT_SEEDS,
  Stores: STORE_SEEDS,
  "Queues, topics and messages": [...QUEUE_SEEDS, ...MESSAGE_SEEDS],
  Environment: ENVIRONMENT_SEEDS,
  "GraphQL and the browser": [...GRAPHQL_SEEDS, ...BROWSER_SEEDS],
  "Packages of a workspace": [
    packageExportsSeed(typescript),
    packageExportsSeed(commonjs),
  ],
};

export const PROGRAM_SEEDS = Object.values(SEED_GROUPS).flat();
