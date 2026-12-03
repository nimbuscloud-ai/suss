/**
 * The pack for gRPC services and clients written with `@grpc/grpc-js`,
 * whether a service is loaded with `@grpc/proto-loader`, the legacy
 * `grpc` module or the stubs ts-proto generates for grpc-js. It has no
 * patterns yet, so it reads nothing, and it declares no dependency, so
 * `suss init` suggests it to no project.
 */

import { pack } from "@suss/recognize";

import type { PackDeclaration } from "@suss/ir-core";
import type { PatternPack } from "@suss/recognize";

export function grpcJsFramework(): PatternPack {
  return pack("grpc-js", [], {
    languages: ["typescript", "javascript"],
    recognizedAs: "@suss/framework-grpc-js",
    protocol: "grpc",
  });
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-grpc-js",
  dependencies: [],
  sides: [
    { semantics: "rpc", role: "provider" },
    { semantics: "rpc", role: "consumer" },
  ],
  reads:
    "gRPC services and clients written with @grpc/grpc-js. The pack has no patterns yet, so it doesn't read anything.",
};

export default grpcJsFramework;
