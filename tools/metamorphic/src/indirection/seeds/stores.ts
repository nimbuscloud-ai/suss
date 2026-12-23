/** A read through each database, key and file store a pack reads. */

import { s3Framework } from "@suss/framework-aws-s3";
import activeRecordFramework from "@suss/packs/activerecord";
import dynamoFramework from "@suss/packs/aws-dynamodb";
import secretsManagerFramework from "@suss/packs/aws-secrets-manager";
import ssmFramework from "@suss/packs/aws-ssm";
import bigqueryFramework from "@suss/packs/bigquery";
import bigqueryPythonFramework from "@suss/packs/bigquery-python";
import bigqueryRubyFramework from "@suss/packs/bigquery-ruby";
import drizzleFramework from "@suss/packs/drizzle";
import gcsFramework from "@suss/packs/gcs";
import mongooseFramework from "@suss/packs/mongoose";
import nestjsRestFramework from "@suss/packs/nestjs-rest";
import pgFramework from "@suss/packs/pg";
import pgRubyFramework from "@suss/packs/pg-ruby";
import prismaFramework from "@suss/packs/prisma";
import redisFramework from "@suss/packs/redis";
import sqlalchemyFramework from "@suss/packs/sqlalchemy";
import sqlmodelFramework from "@suss/packs/sqlmodel";
import typeormFramework from "@suss/packs/typeorm";

import { comparedAsCallFrom } from "../calls.js";
import { commonjs, python, ruby, typescript } from "../language.js";
import { packageFiles } from "../library.js";
import { CALL_READERS, typescriptReader } from "../readers.js";
import { callSeed, PYTHON_PACKAGE } from "./call.js";

import type { PatternPack } from "@suss/extractor";
import type { Import, Language } from "../language.js";
import type { ProgramSeed } from "../seed.js";

function typeOf(from: string, name: string): Import[] {
  return [{ from, names: [name], typeOnly: true }];
}

const FIND_USER = `"SELECT id, email FROM users WHERE id = $1", [id]`;

const pgSeed = (language: Language) =>
  callSeed({
    pack: "pg",
    language,
    read: CALL_READERS.typescript(pgFramework),
    library: packageFiles(
      "pg",
      `
export interface QueryResult { rows: any[]; }
export declare class Pool {
  constructor(config?: unknown);
  query(text: string, values?: unknown[]): Promise<QueryResult>;
}
`,
    ),
    object: {
      name: "pool",
      value: "new Pool()",
      imports: [{ from: "pg", names: ["Pool"] }],
      type: "Pool",
      typeImports: typeOf("pg", "Pool"),
    },
    call: (pool) => `${pool}.query(${FIND_USER})`,
    method: { name: "query", use: (query) => `${query}(${FIND_USER})` },
  });

const prismaSeed = callSeed({
  pack: "prisma",
  language: typescript,
  read: CALL_READERS.typescript(prismaFramework),
  library: packageFiles(
    "@prisma/client",
    `
export interface UserDelegate {
  findUnique(args: { where: { id: string }; select?: Record<string, boolean> }): Promise<{ email: string } | null>;
}
export declare class PrismaClient { readonly user: UserDelegate; }
`,
  ),
  object: {
    name: "prisma",
    value: "new PrismaClient()",
    imports: [{ from: "@prisma/client", names: ["PrismaClient"] }],
    type: "PrismaClient",
    typeImports: typeOf("@prisma/client", "PrismaClient"),
  },
  call: (prisma) =>
    `${prisma}.user.findUnique({ where: { id }, select: { email: true } })`,
  method: {
    name: "findUnique",
    use: (findUnique) =>
      `${findUnique}({ where: { id }, select: { email: true } })`,
    bound: (prisma) => `${prisma}.user.findUnique.bind(${prisma}.user)`,
  },
});

const drizzleSeed = callSeed({
  pack: "drizzle",
  language: typescript,
  read: CALL_READERS.typescript(drizzleFramework),
  library: {
    ...packageFiles(
      "drizzle-orm",
      "export declare function eq(a: unknown, b: unknown): unknown;",
    ),
    ...packageFiles(
      "drizzle-orm/node-postgres",
      `
export interface SelectChain extends Promise<any[]> {
  from(table: unknown): SelectChain;
  where(condition: unknown): SelectChain;
}
export interface NodePgDatabase { select(fields?: Record<string, unknown>): SelectChain; }
export declare function drizzle(client: unknown): NodePgDatabase;
`,
    ),
    ...packageFiles(
      "drizzle-orm/pg-core",
      `
export declare function pgTable(name: string, columns: Record<string, unknown>): any;
export declare function text(name: string): unknown;
`,
    ),
    "/app/schema.ts": `import { pgTable, text } from "drizzle-orm/pg-core";

export const users = pgTable("users", { id: text("id"), email: text("email") });
`,
  },
  object: {
    name: "db",
    value: "drizzle(process.env.DATABASE_URL)",
    imports: [{ from: "drizzle-orm/node-postgres", names: ["drizzle"] }],
    type: "NodePgDatabase",
    typeImports: typeOf("drizzle-orm/node-postgres", "NodePgDatabase"),
  },
  call: (db) =>
    `${db}.select({ email: users.email }).from(users).where(eq(users.id, id))`,
  callImports: [
    { from: "drizzle-orm", names: ["eq"] },
    { from: "/schema", names: ["users"] },
  ],
  method: {
    name: "select",
    use: (select) =>
      `${select}({ email: users.email }).from(users).where(eq(users.id, id))`,
  },
});

const FIND_ONE = "({ where: { id }, select: { email: true } })";

/** The pack reads a repository that Nest passes to a class, so the class is a controller. */
const typeormSeed: ProgramSeed = {
  pack: "typeorm",
  read: typescriptReader(() => [nestjsRestFramework(), typeormFramework()]),
  ...comparedAsCallFrom((summary) => summary.kind === "handler"),
  parts: {
    language: typescript,
    library: {
      ...packageFiles(
        "@nestjs/common",
        `
export declare function Controller(path?: string): ClassDecorator;
export declare function Get(path?: string): MethodDecorator;
export declare function Param(name?: string): ParameterDecorator;
`,
      ),
      ...packageFiles(
        "@nestjs/typeorm",
        "export declare function InjectRepository(entity: unknown): ParameterDecorator;",
      ),
      ...packageFiles(
        "typeorm",
        `
export declare function Entity(name?: string): ClassDecorator;
export declare class Repository<T> {
  findOne(options: { where: Partial<T>; select?: Record<string, boolean> }): Promise<T | null>;
}
`,
      ),
      "/app/user.ts": `import { Entity } from "typeorm";

@Entity("users")
export class User {
  id!: string;
  email!: string;
}
`,
    },
    main: "users",
    order: ["handler"],
    objects: {
      object: {
        kind: "given",
        ref: "this.users",
        type: "Repository<User>",
        typeImports: [
          ...typeOf("typeorm", "Repository"),
          { from: "/user", names: ["User"] },
        ],
        usage: {
          inside: "handler",
          use: (users) => `${users}.findOne${FIND_ONE}`,
          gives: "a value",
          alsoGiven: [{ name: "id", type: "string" }],
          method: {
            name: "findOne",
            use: (findOne) => `${findOne}${FIND_ONE}`,
          },
        },
      },
    },
    fixed: {
      handler: {
        kind: "custom",
        name: "UsersController",
        imports: [
          { from: "@nestjs/common", names: ["Controller", "Get", "Param"] },
          { from: "@nestjs/typeorm", names: ["InjectRepository"] },
          { from: "typeorm", names: ["Repository"] },
          { from: "/user", names: ["User"] },
        ],
        text: ({ use }, name, inside) => `@Controller()
export class ${name} {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  @Get("/users/:id")
  find(@Param("id") id: string) {
    ${[...inside, `return ${use.object};`].join("\n    ")}
  }
}`,
      },
    },
    uses: [],
  },
};

const mongooseSeed = callSeed({
  pack: "mongoose",
  language: typescript,
  read: CALL_READERS.typescript(mongooseFramework),
  library: packageFiles(
    "mongoose",
    `
export interface Model { findById(id: unknown, projection?: unknown): Promise<unknown>; }
export declare class Schema { constructor(fields?: object); }
export declare function model(name: string, schema?: Schema): Model;
`,
  ),
  object: {
    name: "User",
    value: `model("User", new Schema({ email: String }))`,
    imports: [{ from: "mongoose", names: ["Schema", "model"] }],
    type: "Model",
    typeImports: typeOf("mongoose", "Model"),
  },
  call: (user) => `${user}.findById(id, { email: 1 })`,
  method: {
    name: "findById",
    use: (findById) => `${findById}(id, { email: 1 })`,
  },
  second: {
    name: "Order",
    value: `model("Order", new Schema({ total: Number }))`,
    call: (order) => `${order}.findById(id, { total: 1 })`,
  },
});

const redisSeed = callSeed({
  pack: "redis",
  language: typescript,
  read: CALL_READERS.typescript(redisFramework),
  library: packageFiles(
    "ioredis",
    "export default class Redis { get(key: string): Promise<string | null>; }",
  ),
  object: {
    name: "redis",
    value: "new Redis()",
    imports: [{ from: "ioredis", whole: "Redis" }],
    type: "Redis",
    typeImports: [{ from: "ioredis", whole: "Redis", typeOnly: true }],
  },
  call: (redis) => `${redis}.get("session:" + id)`,
  method: { name: "get", use: (get) => `${get}("session:" + id)` },
});

/** An AWS client, which every operation is sent through as a command. */
function awsSeed(options: {
  readonly pack: string;
  readonly framework: () => PatternPack;
  readonly module: string;
  readonly client: string;
  readonly name: string;
  readonly command: string;
  readonly input: string;
}): ProgramSeed {
  const { pack, framework, module, client, name, command, input } = options;
  const argument = `new ${command}(${input})`;
  return callSeed({
    pack,
    language: typescript,
    read: CALL_READERS.typescript(framework),
    library: packageFiles(
      module,
      `
export declare class ${client} {
  constructor(config?: unknown);
  send(command: unknown): Promise<unknown>;
}
export declare class ${command} { constructor(input: unknown); }
`,
    ),
    object: {
      name,
      value: `new ${client}({})`,
      imports: [{ from: module, names: [client] }],
      type: client,
      typeImports: typeOf(module, client),
    },
    call: (object) => `${object}.send(${argument})`,
    callImports: [{ from: module, names: [command] }],
    method: { name: "send", use: (send) => `${send}(${argument})` },
  });
}

export const awsClientSeed = awsSeed;

const dynamodbSeed = awsSeed({
  pack: "aws-dynamodb",
  framework: dynamoFramework,
  module: "@aws-sdk/client-dynamodb",
  client: "DynamoDBClient",
  name: "dynamo",
  command: "GetItemCommand",
  input: `{ TableName: "orders-v1", Key: { orderId: { S: id } } }`,
});

const s3Seed = awsSeed({
  pack: "aws-s3",
  framework: s3Framework,
  module: "@aws-sdk/client-s3",
  client: "S3Client",
  name: "s3",
  command: "GetObjectCommand",
  input: `{ Bucket: "receipts-v1", Key: id }`,
});

const ssmSeed = awsSeed({
  pack: "aws-ssm",
  framework: ssmFramework,
  module: "@aws-sdk/client-ssm",
  client: "SSMClient",
  name: "ssm",
  command: "GetParameterCommand",
  input: `{ Name: "/shop/db/host" }`,
});

const secretsSeed = awsSeed({
  pack: "aws-secrets-manager",
  framework: secretsManagerFramework,
  module: "@aws-sdk/client-secrets-manager",
  client: "SecretsManagerClient",
  name: "secrets",
  command: "GetSecretValueCommand",
  input: `{ SecretId: "shop/db/password" }`,
});

const gcsSeed = callSeed({
  pack: "gcs",
  language: typescript,
  read: CALL_READERS.typescript(gcsFramework),
  library: packageFiles(
    "@google-cloud/storage",
    `
export declare class File { download(): Promise<[Uint8Array]>; }
export declare class Bucket { file(path: string): File; }
export declare class Storage { constructor(options?: unknown); bucket(name: string): Bucket; }
`,
  ),
  object: {
    name: "storage",
    value: "new Storage()",
    imports: [{ from: "@google-cloud/storage", names: ["Storage"] }],
    type: "Storage",
    typeImports: typeOf("@google-cloud/storage", "Storage"),
  },
  call: (storage) => `${storage}.bucket("receipts").file(id).download()`,
  method: {
    name: "bucket",
    use: (bucket) => `${bucket}("receipts").file(id).download()`,
  },
});

const USERS_IN_BIGQUERY = `"SELECT email FROM shop.users"`;

const bigquerySeed = callSeed({
  pack: "bigquery",
  language: typescript,
  read: CALL_READERS.typescript(bigqueryFramework),
  library: packageFiles(
    "@google-cloud/bigquery",
    `
export declare class BigQuery {
  constructor(options?: unknown);
  query(query: unknown): Promise<[unknown[]]>;
}
`,
  ),
  object: {
    name: "bigquery",
    value: "new BigQuery()",
    imports: [{ from: "@google-cloud/bigquery", names: ["BigQuery"] }],
    type: "BigQuery",
    typeImports: typeOf("@google-cloud/bigquery", "BigQuery"),
  },
  call: (bigquery) => `${bigquery}.query(${USERS_IN_BIGQUERY})`,
  method: { name: "query", use: (query) => `${query}(${USERS_IN_BIGQUERY})` },
});

const bigqueryPythonSeed = callSeed({
  pack: "bigquery-python",
  language: python,
  read: CALL_READERS.python(bigqueryPythonFramework),
  library: PYTHON_PACKAGE,
  object: {
    name: "client",
    value: "bigquery.Client()",
    imports: [{ from: "google.cloud", names: ["bigquery"] }],
    type: "bigquery.Client",
    typeImports: [{ from: "google.cloud", names: ["bigquery"] }],
  },
  call: (client) => `${client}.query(${USERS_IN_BIGQUERY})`,
  method: { name: "query", use: (query) => `${query}(${USERS_IN_BIGQUERY})` },
});

const bigqueryRubySeed = callSeed({
  pack: "bigquery-ruby",
  language: ruby,
  read: CALL_READERS.ruby(bigqueryRubyFramework),
  object: {
    name: "client",
    value: "Google::Cloud::Bigquery.new",
    imports: [{ from: "google/cloud/bigquery" }],
  },
  call: (client) => `${client}.query(${USERS_IN_BIGQUERY})`,
  method: { name: "query", use: (query) => `${query}(${USERS_IN_BIGQUERY})` },
});

const SQLALCHEMY_MODELS = `from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column()


SessionLocal = sessionmaker(create_engine("postgresql://localhost/shop"))
`;

const sqlalchemySeed = callSeed({
  pack: "sqlalchemy",
  language: python,
  read: CALL_READERS.python(() =>
    sqlalchemyFramework({ storageSystem: "postgresql" }),
  ),
  library: { ...PYTHON_PACKAGE, "app/models.py": SQLALCHEMY_MODELS },
  object: {
    name: "session",
    value: "SessionLocal()",
    imports: [{ from: "/models", names: ["SessionLocal"] }],
    type: "Session",
    typeImports: [{ from: "sqlalchemy.orm", names: ["Session"] }],
  },
  call: (session) => `${session}.get(User, id)`,
  callImports: [{ from: "/models", names: ["User"] }],
  method: { name: "get", use: (get) => `${get}(User, id)` },
});

const SQLMODEL_MODELS = `from sqlmodel import Field, SQLModel, create_engine

engine = create_engine("postgresql://localhost/shop")


class User(SQLModel, table=True):
    id: str = Field(primary_key=True)
    email: str
`;

const sqlmodelSeed = callSeed({
  pack: "sqlmodel",
  language: python,
  read: CALL_READERS.python(() =>
    sqlmodelFramework({ storageSystem: "postgresql" }),
  ),
  library: { ...PYTHON_PACKAGE, "app/models.py": SQLMODEL_MODELS },
  object: {
    name: "session",
    value: "Session(engine)",
    imports: [
      { from: "sqlmodel", names: ["Session"] },
      { from: "/models", names: ["engine"] },
    ],
    type: "Session",
    typeImports: [{ from: "sqlmodel", names: ["Session"] }],
  },
  call: (session) => `${session}.get(User, id)`,
  callImports: [{ from: "/models", names: ["User"] }],
  method: { name: "get", use: (get) => `${get}(User, id)` },
});

const FIND_ACCOUNT = `"SELECT email FROM accounts WHERE id = $1", [id]`;

const pgRubySeed = callSeed({
  pack: "pg-ruby",
  language: ruby,
  read: CALL_READERS.ruby(pgRubyFramework),
  object: {
    name: "db",
    value: `PG.connect(dbname: "shop")`,
    imports: [{ from: "pg" }],
  },
  call: (db) => `${db}.exec_params(${FIND_ACCOUNT})`,
  method: {
    name: "exec_params",
    use: (exec) => `${exec}(${FIND_ACCOUNT})`,
  },
});

/** Ruby reaches a model through its constant, so the class is the object. */
const activeRecordSeed = callSeed({
  pack: "activerecord",
  language: ruby,
  read: CALL_READERS.ruby(() =>
    activeRecordFramework({ storageSystem: "postgresql" }),
  ),
  library: {
    "app/models/user.rb": "class User < ActiveRecord::Base\nend\n",
    "app/models/order.rb": "class Order < ActiveRecord::Base\nend\n",
  },
  object: {
    name: "users",
    value: "User",
    imports: [{ from: "/models/user" }],
    isWrittenInTheCall: true,
  },
  call: (users) => `${users}.find_by(id: id)`,
  method: { name: "find_by", use: (findBy) => `${findBy}(id: id)` },
  second: {
    name: "orders",
    value: "Order",
    imports: [{ from: "/models/order" }],
    call: (orders) => `${orders}.find_by(number: id)`,
  },
});

export const STORE_SEEDS = [
  pgSeed(typescript),
  pgSeed(commonjs),
  prismaSeed,
  drizzleSeed,
  typeormSeed,
  mongooseSeed,
  bigquerySeed,
  sqlalchemySeed,
  sqlmodelSeed,
  bigqueryPythonSeed,
  activeRecordSeed,
  pgRubySeed,
  bigqueryRubySeed,
  redisSeed,
  dynamodbSeed,
  s3Seed,
  gcsSeed,
  ssmSeed,
  secretsSeed,
];
