/**
 * The library each pack's units are read with, for a pack that lists the
 * libraries its framework can run on. The adapter settles it once, before
 * anything else reads the pack list.
 *
 * Nest runs on Express unless the app installs Nest's Fastify platform,
 * and a handler that takes `@Res()` gets that library's own response
 * object. The nearest package.json at or above the project that lists
 * any of the pack's platforms decides which. When that manifest lists
 * more than one, or no manifest lists any, the adapter reads the pack's
 * first platform and puts the reason on it, so each unit that takes the
 * response object comes out at low confidence with that reason.
 */

import fs from "node:fs";
import path from "node:path";

import { readJson } from "./workspacePatterns.js";

import type { PatternPack, PlatformPatterns } from "@suss/extractor";

export interface SettledPlatforms {
  frameworks: PatternPack[];
  /** The manifests the choice was read from, for the cache's key. */
  manifests: string[];
}

export function settlePlatforms(
  frameworks: PatternPack[],
  anchor: string | undefined,
): SettledPlatforms {
  const manifests: string[] = [];
  const settled = frameworks.map((pack) => {
    if (pack.platforms === undefined || pack.platforms.length === 0) {
      return pack;
    }
    const choice = platformChoice(pack.platforms, anchor);
    manifests.push(...choice.read);
    return { ...pack, platforms: [choice.platform] };
  });
  return { frameworks: settled, manifests: [...new Set(manifests)] };
}

/** The platform a pack's units are read with: the one `settlePlatforms` kept, or the framework's default. */
export function platformRead(pack: PatternPack): PlatformPatterns | undefined {
  return pack.platforms?.[0];
}

interface PlatformChoice {
  platform: PlatformPatterns;
  read: string[];
}

function platformChoice(
  platforms: readonly PlatformPatterns[],
  anchor: string | undefined,
): PlatformChoice {
  const [first] = platforms as [PlatformPatterns, ...PlatformPatterns[]];
  const read: string[] = [];
  for (const manifest of manifestsAbove(anchor)) {
    read.push(manifest);
    const listed = platforms.filter((one) =>
      listedIn(manifest).has(one.dependency),
    );
    if (listed.length === 1) {
      return { platform: listed[0] as PlatformPatterns, read };
    }

    if (listed.length > 1) {
      const both = listed.map((one) => one.dependency).join(" and ");
      return {
        platform: {
          ...first,
          unsettled: `package.json lists ${both}, so suss couldn't tell which one the app runs on and read the response object as ${first.dependency} sends it`,
        },
        read,
      };
    }
  }
  const either = platforms.map((one) => one.dependency).join(" or ");
  return {
    platform: {
      ...first,
      unsettled: `no package.json at or above the project lists ${either}, so suss read the response object as ${first.dependency} sends it`,
    },
    read,
  };
}

function manifestsAbove(anchor: string | undefined): string[] {
  if (anchor === undefined) {
    return [];
  }
  const found: string[] = [];
  for (let dir = path.resolve(anchor); ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, "package.json");
    if (fs.existsSync(manifest)) {
      found.push(manifest);
    }

    if (path.dirname(dir) === dir) {
      return found;
    }
  }
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

function listedIn(manifest: string): Set<string> {
  const parsed = readJson(manifest);
  if (typeof parsed !== "object" || parsed === null) {
    return new Set();
  }
  const fields = parsed as Record<string, unknown>;
  return new Set(
    DEPENDENCY_FIELDS.flatMap((field) => {
      const listed = fields[field];
      return typeof listed === "object" && listed !== null
        ? Object.keys(listed)
        : [];
    }),
  );
}
