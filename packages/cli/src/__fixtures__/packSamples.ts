/**
 * Code each built-in pack reads, for a test that runs every pack.
 *
 * A pack with folders under `fixtures/` is run over those, which its own
 * tests read too, so a kind of boundary added there is seen here. A pack
 * without one has a few lines written out below.
 */

export interface PackSample {
  /** Folders under `fixtures/`. */
  folders?: readonly string[];
  /** Source files by path, for a pack without a folder. */
  files?: Readonly<Record<string, string>>;
  /** The declarations of each library `files` imports, by module name. */
  library?: Readonly<Record<string, string>>;
  /** Packs that find the units this one reads calls inside. */
  beside?: readonly string[];
  /** The pack's options, for one that does not read anything without them. */
  options?: Readonly<Record<string, unknown>>;
}

const WITH_POSTGRES = { storageSystem: "postgresql" };

const goModuleUsing = (requirement: string): string =>
  `module example.com/orders\n\ngo 1.24\n\nrequire ${requirement}\n`;

export const PACK_SAMPLES: Readonly<Record<string, PackSample>> = {
  "ts-rest": { folders: ["ts-rest", "ts-rest-client"] },
  "react-router": { folders: ["react-router"] },
  express: { folders: ["express"] },
  fastify: { folders: ["fastify"] },
  hono: { folders: ["hono"] },
  nextjs: { folders: ["nextjs"] },
  react: { folders: ["react"] },
  "react-query": { folders: ["react-query"] },
  apollo: { folders: ["apollo"] },
  "nestjs-graphql": { folders: ["nestjs-graphql"] },
  "nestjs-microservices": {
    library: {
      "@nestjs/common":
        "export declare function Controller(prefix?: string): ClassDecorator;",
      "@nestjs/microservices": `
        export declare function EventPattern(pattern?: string): MethodDecorator;
        export declare abstract class ClientProxy {
          emit(pattern: any, data: unknown): Promise<unknown>;
        }
      `,
    },
    files: {
      "orders.controller.ts": `
        import { Controller } from "@nestjs/common";
        import { ClientProxy, EventPattern } from "@nestjs/microservices";

        @Controller()
        export class OrdersController {
          constructor(private readonly client: ClientProxy) {}

          @EventPattern("order.placed")
          async placed(data: { id: string }) {
            this.client.emit("order.recorded", { id: data.id });
            return data.id;
          }
        }
      `,
    },
  },
  "nestjs-rest": { folders: ["nestjs-rest"] },
  "aws-lambda": {
    folders: [
      "aws-lambda",
      "aws-sqs-consumers",
      "lambda-invoke",
      "appsync-lambda",
    ],
  },
  "aws-lambda-python": {
    folders: ["queue-consumer-closure-python", "appsync-lambda"],
  },
  "aws-lambda-ruby": {
    folders: ["queue-consumer-closure-ruby", "appsync-lambda"],
  },
  "cloudflare-workers": {
    folders: ["cloudflare-worker-stores", "cloudflare-worker-triggers"],
  },
  prisma: { folders: ["how-is-used-typescript"], beside: ["express"] },
  drizzle: { folders: ["drizzle"] },
  mongoose: { folders: ["mongoose"] },
  typeorm: { folders: ["typeorm"], beside: ["nestjs-rest"] },
  "aws-sqs": { folders: ["aws-sqs"] },
  "aws-sns": { folders: ["aws-sns"] },
  "aws-eventbridge": { folders: ["aws-eventbridge"] },
  bullmq: {
    library: {
      bullmq: `
        export declare class Job<D = any> { data: D; }
        export declare class Queue<D = any> {
          constructor(name: string, opts?: unknown);
          add(name: string, data: D): Promise<Job<D>>;
        }
        export declare class Worker<D = any> {
          constructor(name: string, processor: (job: Job<D>) => Promise<unknown>);
        }
      `,
    },
    files: {
      "signUps.ts": `
        import { Queue, Worker } from "bullmq";

        const emails = new Queue("emails");
        export const worker = new Worker("signUps", async (job) => {
          await emails.add("welcome", { userId: job.data.userId });
        });
      `,
    },
  },
  "aws-dynamodb": { folders: ["storage-wrapper"] },
  "aws-s3": {
    library: {
      "@aws-sdk/client-s3": `
        export declare class S3Client { send(command: unknown): Promise<unknown>; }
        export declare class GetObjectCommand { constructor(input: unknown); }
      `,
    },
    files: {
      "reports.ts": `
        import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

        const client = new S3Client();
        export async function report(id: string) {
          return client.send(new GetObjectCommand({ Bucket: "reports", Key: id }));
        }
      `,
    },
  },
  "aws-secrets-manager": { folders: ["aws-config-stores"] },
  "aws-ssm": { folders: ["aws-config-stores"] },
  gcs: { folders: ["terraform-stores"] },
  bigquery: {
    library: {
      "@google-cloud/bigquery": `
        export declare class BigQuery {
          query(query: unknown): Promise<[unknown[]]>;
        }
      `,
    },
    files: {
      "accounts.ts": `
        import { BigQuery } from "@google-cloud/bigquery";

        const bigquery = new BigQuery();
        export async function accounts() {
          return bigquery.query("SELECT id FROM \`analytics.core.accounts\`");
        }
      `,
    },
  },
  "bigquery-python": { folders: ["python-bigquery"] },
  pg: { folders: ["typescript-job"], beside: ["node"] },
  redis: { folders: ["terraform-stores"], beside: ["express"] },
  zustand: {
    library: {
      zustand: `
        export interface StoreApi<T> {
          setState(partial: Partial<T>): void;
          getState(): T;
        }
        export declare function create<T>(
          init: (set: StoreApi<T>["setState"]) => T,
        ): StoreApi<T>;
      `,
    },
    files: {
      "cart.ts": `
        import { create } from "zustand";

        const useCart = create<{ items: number }>(() => ({ items: 0 }));
        export function empty() { useCart.setState({ items: 0 }); }
      `,
    },
  },
  vitest: { folders: ["covered-by-vitest"] },
  fetch: { folders: ["fetch"] },
  axios: {
    folders: ["axios"],
    files: {
      "orders.ts": `
        import axios from "axios";

        export async function orders() {
          return axios.get("https://api.example.com/orders");
        }
      `,
    },
  },
  "hey-api": { folders: ["hey-api"] },
  "openapi-fetch": {
    library: {
      "openapi-fetch": `
        export default function createClient<T>(options: unknown): {
          GET(path: string, init?: unknown): Promise<{ data: unknown }>;
        };
      `,
    },
    files: {
      "orders.ts": `
        import createClient from "openapi-fetch";

        const client = createClient({ baseUrl: "https://api.example.com" });
        export async function orders() { return client.GET("/orders"); }
      `,
    },
  },
  "apollo-client": { folders: ["apollo-client"] },
  node: { folders: ["node-runtime"] },
  "package-exports": {
    files: {
      "package.json": JSON.stringify({
        name: "shop",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/prices/package.json": JSON.stringify({
        name: "@shop/prices",
        main: "src/index.ts",
      }),
      "packages/prices/src/index.ts":
        "export function priceOf(id: string): number { return id.length; }",
    },
  },
  fastapi: { folders: ["python-fastapi"] },
  "flask-restx": { folders: ["python-webapp"] },
  "graphql-ruby": {
    folders: ["ruby-graphql"],
    options: { root: "app/graphql" },
  },
  sqlalchemy: {
    folders: ["fastapi-tenant"],
    beside: ["fastapi"],
    options: WITH_POSTGRES,
  },
  sqlmodel: {
    folders: ["effect-placement-python"],
    beside: ["fastapi"],
    options: WITH_POSTGRES,
  },
  celery: { folders: ["how-is-used-python"], beside: ["fastapi"] },
  pytest: { folders: ["covered-by-pytest"] },
  activerecord: {
    folders: ["effect-placement-ruby"],
    beside: ["rails"],
    options: WITH_POSTGRES,
  },
  activejob: { folders: ["ruby-jobs"] },
  sidekiq: { folders: ["ruby-jobs"] },
  "bigquery-ruby": { folders: ["ruby-bigquery"], beside: ["rails"] },
  "pg-ruby": { folders: ["ruby-pg"], beside: ["rails"] },
  rails: { folders: ["ruby-rails"] },
  rspec: { folders: ["covered-by-rspec"] },
  "factory-bot": { folders: ["covered-by-rspec"], beside: ["rspec"] },
  fabrication: { folders: ["covered-by-rspec"], beside: ["rspec"] },
  minitest: { folders: ["covered-by-minitest"] },
  requests: { folders: ["request-method-keyword-python"] },
  httpx: {
    files: {
      "orders.py": [
        "import httpx",
        "",
        "def orders():",
        '    return httpx.get("https://api.example.com/orders")',
      ].join("\n"),
    },
  },
  aiohttp: {
    files: {
      "orders.py": [
        "import aiohttp",
        "",
        "async def orders():",
        "    async with aiohttp.ClientSession() as session:",
        '        return await session.get("https://api.example.com/orders")',
      ].join("\n"),
    },
  },
  faraday: { folders: ["per-site-client-ruby"] },
  "net-http": { folders: ["request-method-keyword-ruby"] },
  "go-net-http": { folders: ["go-orders"] },
  "go-http": { folders: ["go-orders"] },
  "database-sql": {
    folders: ["go-orders"],
    beside: ["go-net-http"],
    options: WITH_POSTGRES,
  },
  gin: {
    files: {
      "go.mod": goModuleUsing("github.com/gin-gonic/gin v1.10.0"),
      "main.go": [
        "package main",
        "",
        'import "github.com/gin-gonic/gin"',
        "",
        "func main() {",
        "\tr := gin.Default()",
        '\tr.GET("/orders/:id", func(c *gin.Context) { c.JSON(200, gin.H{}) })',
        "\tr.Run()",
        "}",
      ].join("\n"),
    },
  },
  chi: {
    files: {
      "go.mod": goModuleUsing("github.com/go-chi/chi/v5 v5.1.0"),
      "main.go": [
        "package main",
        "",
        "import (",
        '\t"net/http"',
        "",
        '\t"github.com/go-chi/chi/v5"',
        ")",
        "",
        "func main() {",
        "\tr := chi.NewRouter()",
        '\tr.Get("/orders/{id}", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })',
        '\thttp.ListenAndServe(":80", r)',
        "}",
      ].join("\n"),
    },
  },
  "gorilla-mux": {
    files: {
      "go.mod": goModuleUsing("github.com/gorilla/mux v1.8.1"),
      "main.go": [
        "package main",
        "",
        "import (",
        '\t"net/http"',
        "",
        '\t"github.com/gorilla/mux"',
        ")",
        "",
        "func main() {",
        "\tr := mux.NewRouter()",
        '\tr.HandleFunc("/orders/{id}", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }).Methods("GET")',
        '\thttp.ListenAndServe(":80", r)',
        "}",
      ].join("\n"),
    },
  },
  axum: { folders: ["rust-orders"] },
  reqwest: { folders: ["rust-orders"] },
};

/**
 * Code that reads the environment, and a pack that does not state that it
 * reads it, for each adapter that reads the environment itself.
 */
export const ADAPTER_SAMPLES: Readonly<
  Record<string, { pack: string; sample: PackSample }>
> = {
  python: { pack: "celery", sample: { folders: ["python-job"] } },
  ruby: { pack: "sidekiq", sample: { folders: ["ruby-concern-env"] } },
  go: { pack: "go-net-http", sample: { folders: ["go-orders"] } },
};
