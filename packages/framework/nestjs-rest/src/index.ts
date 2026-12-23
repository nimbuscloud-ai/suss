// NestJS wires routing itself, so user code has no `app.get(...)` call to
// find and this pack discovers routes by their decorators. The README
// covers how a path and method are built and what is not read yet.

import { z } from "zod";

import {
  expressResponseTerminals,
  expressStatusWrites,
} from "@suss/framework-express";
import {
  fastifyReplyTerminals,
  fastifyStatusWrites,
} from "@suss/framework-fastify";

import { HTTP_STATUS_CONSTANTS } from "./httpStatus.js";

import type { ParameterAddress, PatternPack } from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

/**
 * The CLI checks a `-f nestjs-rest=config.json` file against this schema.
 * A config file may not set a key that only a dependency stub fills.
 */
export const optionsSchema = z
  .object({
    /**
     * Class decorators that wrap `@Controller()` in a package outside the
     * project. A dependency stub fills this. A wrapper written in the
     * project needs no entry, because the adapter reads its body and
     * sees it call `Controller` from `@nestjs/common`.
     */
    classDecorators: z.array(z.string()).optional(),
  })
  .strict();

export type NestjsRestPackOptions = z.infer<typeof optionsSchema>;

const NEST_APPLICATION = {
  importModule: "@nestjs/core",
  importName: "NestFactory",
  factory: "create",
};

// The numbers `RequestMethod` in `@nestjs/common` gives each verb.
const REQUEST_METHODS: Record<number, string> = {
  0: "GET",
  1: "POST",
  2: "PUT",
  3: "DELETE",
  4: "PATCH",
  5: "*",
  6: "OPTIONS",
  7: "HEAD",
};

// `@Res()` hands a handler the response object of the library Nest runs
// on, wherever the parameter is.
const RES: ParameterAddress = { parameterRole: "response" };

// The status each exception class `@nestjs/common` exports sends.
const NEST_EXCEPTION_STATUSES: Record<string, number> = {
  BadRequestException: 400,
  UnauthorizedException: 401,
  ForbiddenException: 403,
  NotFoundException: 404,
  MethodNotAllowedException: 405,
  NotAcceptableException: 406,
  RequestTimeoutException: 408,
  ConflictException: 409,
  GoneException: 410,
  PreconditionFailedException: 412,
  PayloadTooLargeException: 413,
  UnsupportedMediaTypeException: 415,
  ImATeapotException: 418,
  MisdirectedException: 421,
  UnprocessableEntityException: 422,
  InternalServerErrorException: 500,
  NotImplementedException: 501,
  BadGatewayException: 502,
  ServiceUnavailableException: 503,
  GatewayTimeoutException: 504,
  HttpVersionNotSupportedException: 505,
};

// The status each response decorator `@nestjs/swagger` exports declares.
// `ApiResponse` reads it from its options.
const SWAGGER_RESPONSE_DECORATORS: Record<string, number | null> = {
  ApiResponse: null,
  ApiOkResponse: 200,
  ApiCreatedResponse: 201,
  ApiAcceptedResponse: 202,
  ApiNoContentResponse: 204,
  ApiMovedPermanentlyResponse: 301,
  ApiFoundResponse: 302,
  ApiBadRequestResponse: 400,
  ApiUnauthorizedResponse: 401,
  ApiForbiddenResponse: 403,
  ApiNotFoundResponse: 404,
  ApiMethodNotAllowedResponse: 405,
  ApiNotAcceptableResponse: 406,
  ApiRequestTimeoutResponse: 408,
  ApiConflictResponse: 409,
  ApiGoneResponse: 410,
  ApiPreconditionFailedResponse: 412,
  ApiPayloadTooLargeResponse: 413,
  ApiUnsupportedMediaTypeResponse: 415,
  ApiUnprocessableEntityResponse: 422,
  ApiTooManyRequestsResponse: 429,
  ApiInternalServerErrorResponse: 500,
  ApiNotImplementedResponse: 501,
  ApiBadGatewayResponse: 502,
  ApiServiceUnavailableResponse: 503,
  ApiGatewayTimeoutResponse: 504,
};

export function nestjsRestFramework(
  options: NestjsRestPackOptions = {},
): PatternPack {
  return {
    name: "nestjs-rest",
    languages: ["typescript"],
    protocol: "http",

    discovery: [
      {
        kind: "handler",
        match: {
          type: "decoratedRoute",
          importModule: "@nestjs/common",
          // The first match wins, so the framework's own decorator is
          // tried before any wrapper.
          classDecorators: ["Controller", ...(options.classDecorators ?? [])],
          methodDecoratorRouteMap: {
            Get: "GET",
            Post: "POST",
            Put: "PUT",
            Delete: "DELETE",
            Patch: "PATCH",
            Options: "OPTIONS",
            Head: "HEAD",
            All: "*",
          },
          // Nest sends 201 for a POST and 200 for every other verb, and
          // `@HttpCode(n)` sets the status for one handler.
          defaultStatusCodes: { Post: 201 },
          statusCodeDecorator: "HttpCode",
          statusCodeConstants: HTTP_STATUS_CONSTANTS,
          redirect: {
            decorator: "Redirect",
            statusPosition: 1,
            defaultStatus: 302,
            statusKey: "statusCode",
          },
          globalPrefix: {
            method: "setGlobalPrefix",
            application: NEST_APPLICATION,
            // An exclusion is a path, or a `RouteInfo` whose method is a
            // member of Nest's `RequestMethod` enum.
            exclude: {
              option: "exclude",
              pathKey: "path",
              methodKey: "method",
              methods: REQUEST_METHODS,
            },
          },
          // A spec `@nestjs/swagger` generates declares these statuses
          // because of the decorators, whether or not a path sends them.
          declaredStatuses: {
            importModule: "@nestjs/swagger",
            decorators: SWAGGER_RESPONSE_DECORATORS,
            statusKey: "status",
          },
          // `app.enableVersioning()` with no options is URI versioning,
          // which serves version 1 of a route at `/v1/...`.
          versioning: {
            option: "version",
            decorator: "Version",
            neutral: "VERSION_NEUTRAL",
            call: { method: "enableVersioning", application: NEST_APPLICATION },
            typeKey: "type",
            types: {
              "VersioningType.URI": "path",
              "VersioningType.HEADER": "outsidePath",
              "VersioningType.MEDIA_TYPE": "outsidePath",
              "VersioningType.CUSTOM": "outsidePath",
            },
            typeNumbers: {
              0: "path",
              1: "outsidePath",
              2: "outsidePath",
              3: "outsidePath",
            },
            defaultType: "path",
            pathPrefix: { key: "prefix", default: "v" },
            defaultVersionKey: "defaultVersion",
          },
        },
        requiresImport: ["@nestjs/common"],
      },
    ],

    terminals: [
      // NestJS sends the returned value as the body, unless a plain
      // `@Res()` takes the response. The route's own status replaces this
      // 200, and a status set through `@Res({ passthrough: true })` wins.
      {
        kind: "response",
        match: { type: "returnStatement", excludeCallReturns: false },
        extraction: {
          defaultStatusCode: 200,
          sendsWrittenStatus: true,
        },
        whenFrameworkResponds: true,
      },
      {
        // `throw new BadRequestException()`: NestJS's exception filter
        // sends the status that class is for. Any other throw keeps no
        // status and stays a throw.
        kind: "throw",
        match: { type: "throwExpression" },
        extraction: {
          statusCode: {
            from: "constructor",
            codes: NEST_EXCEPTION_STATUSES,
            // `new HttpException(body, status)`
            statusArgument: { HttpException: 1 },
            statusConstants: [
              { modules: ["@nestjs/common"], values: HTTP_STATUS_CONSTANTS },
            ],
          },
        },
        producesResponse: true,
      },
      {
        // A method that runs off the end returns undefined, and Nest
        // sends the same empty response it sends for a bare `return;`.
        kind: "response",
        match: { type: "functionFallthrough" },
        extraction: {
          defaultStatusCode: 200,
          sendsWrittenStatus: true,
        },
        whenFrameworkResponds: true,
      },
    ],

    // Nest runs on Express unless the app installs its Fastify platform.
    platforms: [
      {
        dependency: "@nestjs/platform-express",
        terminals: expressResponseTerminals(RES),
        statusWrites: expressStatusWrites(RES),
      },
      {
        dependency: "@nestjs/platform-fastify",
        terminals: fastifyReplyTerminals(RES),
        statusWrites: fastifyStatusWrites(RES),
      },
    ],

    inputMapping: {
      type: "decoratedParams",
      decoratorRoleMap: {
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
      },
      takesResponse: {
        roles: ["response", "next"],
        unlessOption: "passthrough",
      },
    },
    requestMethod: [["request", "method"]],
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-nestjs-rest",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [{ ecosystem: "npm", name: "@nestjs/common" }],
  reads: "NestJS REST controllers.",
};

export default nestjsRestFramework;
