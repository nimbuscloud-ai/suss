/**
 * The Ruby pack for gRPC services and clients written with the grpc
 * gem. It has no patterns yet, so it reads nothing, and it declares no
 * dependency, so `suss init` suggests it to no project.
 */

import type { RubyPack } from "@suss/adapter-ruby";
import type { PackDeclaration } from "@suss/ir-core";

export function grpcRubyFramework(): RubyPack {
  return { name: "grpc-ruby", protocol: "grpc", discovery: [] };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-grpc-ruby",
  dependencies: [],
  sides: [
    { semantics: "rpc", role: "provider" },
    { semantics: "rpc", role: "consumer" },
  ],
  reads:
    "gRPC services and clients written with the grpc gem (Ruby). The pack has no patterns yet, so it doesn't read anything.",
};

export default grpcRubyFramework;
