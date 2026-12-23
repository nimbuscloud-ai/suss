// What Nest runs around a route besides its handler. The README says
// which of these suss reads and which leave a gap on the route.

import type { RouteWrapperForms } from "@suss/extractor";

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

export const NEST_ROUTE_WRAPPERS: RouteWrapperForms = {
  forms: [
    {
      what: "guard",
      runs: "before",
      decorator: "UseGuards",
      applicationMethod: "useGlobalGuards",
      token: "APP_GUARD",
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
        classTypesOn: ["Body", "Query", "Param"],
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
        importModules: [
          "@nestjs/common",
          "@nestjs/platform-express",
          "@nestjs/platform-fastify",
        ],
        names: [
          "INestApplication",
          "NestExpressApplication",
          "NestFastifyApplication",
        ],
      },
      errorHandlerParameters: 4,
    },
  },
  library: {
    "@nestjs/common": {
      DefaultValuePipe: "neverResponds",
      ValidationPipe: "checksClassTypes",
    },
  },
};
