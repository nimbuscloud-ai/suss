import nestjsRestFramework from "@suss/packs/nestjs-rest";

import { typescript } from "../../language.js";
import { packageFiles } from "../../library.js";
import { typescriptReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";

import type { Import } from "../../language.js";
import type { Parts } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";

const LIBRARY = {
  ...packageFiles(
    "@nestjs/common",
    `
export interface ExecutionContext { switchToHttp(): { getRequest(): any }; }
export interface CanActivate { canActivate(context: ExecutionContext): boolean; }
export interface INestApplication {
  setGlobalPrefix(prefix: string): this;
  useGlobalFilters(...filters: unknown[]): this;
  listen(port: number): Promise<void>;
}
export declare class HttpException extends Error { constructor(message: string, status: number); }
export declare class BadRequestException extends HttpException { constructor(message?: string); }
export declare class UnauthorizedException extends HttpException { constructor(message?: string); }
export declare function Module(options: { controllers?: unknown[]; providers?: unknown[] }): ClassDecorator;
export declare function Controller(path?: string): ClassDecorator;
export declare function Injectable(): ClassDecorator;
export declare function Catch(...types: unknown[]): ClassDecorator;
export declare function UseGuards(...guards: unknown[]): MethodDecorator & ClassDecorator;
export declare function Get(path?: string): MethodDecorator;
export declare function Req(): ParameterDecorator;
`,
  ),
  ...packageFiles(
    "@nestjs/core",
    `
import type { INestApplication } from "@nestjs/common";
export declare const NestFactory: { create(module: unknown): Promise<INestApplication> };
`,
  ),
  ...packageFiles(
    "express",
    "export interface Request { headers: Record<string, string | undefined>; query: Record<string, string | undefined>; }",
  ),
};

function common(...names: readonly string[]): Import[] {
  return [{ from: "@nestjs/common", names }];
}

const REQUEST_TYPE: Import = {
  from: "express",
  names: ["Request"],
  typeOnly: true,
};

const NEST: Parts = {
  language: typescript,
  library: LIBRARY,
  main: "index",
  order: ["middleware", "handler", "failed", "wiring", "app"],
  objects: {
    app: {
      kind: "made",
      name: "app",
      value: "NestFactory.create(AppModule)",
      isAwaited: true,
      imports: [{ from: "@nestjs/core", names: ["NestFactory"] }],
      type: "INestApplication",
      typeImports: [
        {
          from: "@nestjs/common",
          names: ["INestApplication"],
          typeOnly: true,
        },
      ],
      needs: ["middleware", "handler", "wiring"],
    },
    request: {
      kind: "given",
      ref: "request",
      type: "Request",
      typeImports: [REQUEST_TYPE],
      usage: {
        inside: "handler",
        use: (request) => `${request}.query.id`,
        gives: "a value",
      },
    },
    response: {
      kind: "made",
      madeIn: "handler",
      name: "noId",
      value: `new BadRequestException("no id")`,
      imports: common("BadRequestException"),
      type: "BadRequestException",
      typeImports: common("BadRequestException"),
    },
    handler: {
      kind: "custom",
      name: "ItemsController",
      imports: [
        ...common("BadRequestException", "Controller", "Get", "Req"),
        ...common("UseGuards"),
        REQUEST_TYPE,
      ],
      needs: ["middleware"],
      text: ({ ref, use }, name, inside) => `@Controller()
class ${name} {
  @UseGuards(${ref.middleware})
  @Get("/items")
  items(@Req() request: Request) {
    ${[...inside, `if (!${use.request}) {`].join("\n    ")}
      throw ${use.response};
    }
    return { id: 1 };
  }
}`,
    },
    middleware: {
      kind: "custom",
      name: "SessionGuard",
      imports: [
        ...common("Injectable", "UnauthorizedException"),
        {
          from: "@nestjs/common",
          names: ["CanActivate", "ExecutionContext"],
          typeOnly: true,
        },
      ],
      text: (_written, name) => `@Injectable()
class ${name} implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    if (!request.headers.authorization) {
      throw new UnauthorizedException("no session");
    }
    return true;
  }
}`,
    },
  },
  fixed: {
    wiring: {
      kind: "custom",
      name: "AppModule",
      imports: common("Module"),
      text: ({ ref }, name) => `@Module({ controllers: [${ref.handler}] })
class ${name} {}`,
    },
    failed: {
      kind: "custom",
      name: "Failed",
      imports: common("Catch"),
      text: (_written, name) => `@Catch()
class ${name} {
  catch(error: Error, host: any) {
    host.switchToHttp().getResponse().status(500).json({ error: "failed" });
  }
}`,
    },
  },
  uses: [
    {
      kind: "call",
      on: "app",
      method: "setGlobalPrefix",
      args: () => `"shop"`,
      isBoundable: true,
    },
    {
      kind: "call",
      on: "app",
      method: "useGlobalFilters",
      args: (failed) => `new ${failed}()`,
      takes: "failed",
    },
  ],
};

export function nestjsSeed(): ProgramSeed {
  return {
    pack: "nestjs-rest",
    parts: NEST,
    read: typescriptReader(() => [nestjsRestFramework()]),
    ...comparedAsRoute("200", "400", "401", "an error handler"),
  };
}
