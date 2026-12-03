/**
 * The Python pack for gRPC services and clients written with grpcio,
 * both the blocking API and `grpc.aio`. It has no patterns yet, so it
 * reads nothing, and it declares no dependency, so `suss init` suggests
 * it to no project.
 */

import type { PythonPack } from "@suss/adapter-python";
import type { PackDeclaration } from "@suss/ir-core";

export function grpcioFramework(): PythonPack {
  return { name: "grpcio", protocol: "grpc", discovery: [] };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-grpcio",
  dependencies: [],
  sides: [
    { semantics: "rpc", role: "provider" },
    { semantics: "rpc", role: "consumer" },
  ],
  reads:
    "gRPC services and clients written with grpcio (Python). The pack has no patterns yet, so it doesn't read anything.",
};

export default grpcioFramework;
