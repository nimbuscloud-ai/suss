/**
 * The pack for services and clients written with Connect-ES, versions 1
 * and 2, which speak Connect, gRPC and gRPC-Web over one router. It has
 * no patterns yet, so it reads nothing, and it declares no dependency,
 * so `suss init` suggests it to no project.
 */

import { pack } from "@suss/recognize";

import type { PackDeclaration } from "@suss/ir-core";
import type { PatternPack } from "@suss/recognize";

export function connectFramework(): PatternPack {
  return pack("connect", [], {
    languages: ["typescript", "javascript"],
    recognizedAs: "@suss/framework-connect",
    protocol: "connect",
  });
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-connect",
  dependencies: [],
  sides: [
    { semantics: "rpc", role: "provider" },
    { semantics: "rpc", role: "consumer" },
  ],
  reads:
    "Connect services and clients written with Connect-ES. The pack has no patterns yet, so it doesn't read anything.",
};

export default connectFramework;
