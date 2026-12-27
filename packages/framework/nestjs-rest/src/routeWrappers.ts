// What Nest runs around a route besides its handler. The README says
// which of these suss reads and which leave a gap on the route.

import { NEST_RAISES } from "./httpStatus.js";

import type { ClassCheck, RouteWrapperForms } from "@suss/extractor";

export const NEST_APPLICATION = {
  importModule: "@nestjs/core",
  importName: "NestFactory",
  factory: "create",
};

// The numbers `RequestMethod` in `@nestjs/common` gives each verb.
export const REQUEST_METHODS: Record<number, string> = {
  0: "GET",
  1: "POST",
  2: "PUT",
  3: "DELETE",
  4: "PATCH",
  5: "*",
  6: "OPTIONS",
  7: "HEAD",
};

/** What each decorator on a handler's parameter fills it with. */
export const NEST_PARAMETER_ROLES: Record<string, string> = {
  Body: "requestBody",
  Param: "pathParams",
  Query: "queryParams",
  Headers: "headers",
  Req: "request",
  Request: "request",
  Res: "response",
  Response: "response",
  Next: "next",
  Session: "session",
  Ip: "ip",
  HostParam: "host",
  UploadedFile: "file",
  UploadedFiles: "files",
};

const VALIDATION: ClassCheck = {
  name: "ValidationPipe",
  on: ["Body", "Query", "Param"],
  rulesFrom: ["class-validator"],
  noRulesFrom: [
    { module: "class-validator", names: ["Allow", "IsOptional"] },
    { module: "class-transformer" },
    { module: "@nestjs/swagger" },
  ],
  copyRules: {
    modules: ["@nestjs/mapped-types", "@nestjs/swagger", "@nestjs/graphql"],
    names: ["PartialType", "PickType", "OmitType", "IntersectionType"],
  },
  evenWithoutRules: [
    [
      { at: 0, property: ["whitelist"] },
      { at: 0, property: ["forbidNonWhitelisted"] },
    ],
    [{ at: 0, property: ["forbidUnknownValues"] }],
  ],
  checksMoreWith: [
    { at: 0, property: ["expectedType"] },
    { at: 0, property: ["validateCustomDecorators"] },
  ],
};

export const NEST_ROUTE_WRAPPERS: RouteWrapperForms = {
  forms: [
    {
      what: "guard",
      runs: "before",
      decorator: "UseGuards",
      applicationMethod: "useGlobalGuards",
      token: "APP_GUARD",
      method: {
        name: "canActivate",
        returnDecides: {
          refusal: {
            status: 403,
            raises: NEST_RAISES,
            statusFields: ["status"],
          },
          valueGivenBy: [{ module: "rxjs", name: "of" }],
        },
        responseFrom: "getResponse",
        routeFrom: ["getHandler", "getClass"],
      },
    },
    {
      what: "interceptor",
      runs: "around",
      decorator: "UseInterceptors",
      applicationMethod: "useGlobalInterceptors",
      token: "APP_INTERCEPTOR",
    },
    {
      what: "pipe",
      runs: "before",
      decorator: "UsePipes",
      applicationMethod: "useGlobalPipes",
      token: "APP_PIPE",
      onParameters: {
        on: [
          "Body",
          "RawBody",
          "Query",
          "Param",
          "UploadedFile",
          "UploadedFiles",
        ],
        notOn: [
          "Req",
          "Request",
          "Res",
          "Response",
          "Next",
          "Headers",
          "Session",
          "Ip",
          "HostParam",
        ],
        roles: NEST_PARAMETER_ROLES,
        checksClass: VALIDATION,
      },
    },
    {
      what: "exception filter",
      runs: "onThrow",
      decorator: "UseFilters",
      applicationMethod: "useGlobalFilters",
      token: "APP_FILTER",
      catchesDecorator: "Catch",
    },
  ],
  application: { ...NEST_APPLICATION, lookup: "get" },
  provider: {
    importModule: "@nestjs/core",
    tokenKey: "provide",
    valueKeys: ["useClass", "useExisting", "useValue", "useFactory"],
  },
  middleware: {
    what: "middleware",
    registers: "apply",
    covers: "forRoutes",
    leavesOut: "exclude",
    pathKey: "path",
    methodKey: "method",
    versionKey: "version",
    methods: REQUEST_METHODS,
    onApplication: {
      method: "use",
      passedOnBy: ["use", "setGlobalPrefix", "getHttpAdapter", "getInstance"],
      types: {
        importedFrom: [
          "@nestjs/common",
          "@nestjs/platform-express",
          "@nestjs/platform-fastify",
        ],
        named: [
          "INestApplication",
          "NestExpressApplication",
          "NestFastifyApplication",
        ],
      },
      errorHandlerParameters: 4,
    },
  },
};
