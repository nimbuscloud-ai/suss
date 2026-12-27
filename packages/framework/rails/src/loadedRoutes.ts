/**
 * The files a Rails app gets routes from without a line that says which,
 * because its code lists a folder as it starts:
 *
 *     Dir[Rails.root.join("config/routes/*.rb")].each { |file| load file }
 *
 * The adapter works out which files each call loads. The pack says where
 * `Rails.root` is, opens those files, and keeps what was read, so that the
 * next run reads the routes again when the folder has a file more or less.
 */

import fs from "node:fs";
import path from "node:path";

import {
  type FolderSetting,
  filesAddedInFile,
  moduleOpsForFile,
} from "@suss/adapter-ruby";
import {
  type ModuleOps,
  RunReads,
  type UnreadFunction,
  wouldBeInRepositoryOf,
} from "@suss/extractor";
import { folderFilesFrom } from "@suss/recognize/ops";

import { rubyFilesUnder } from "./folders.js";
import { drawDirectoryOf } from "./routes.js";

import type { RoutingReads } from "@suss/adapter-ruby";

const ROOT_WORDS = [
  "Rails.root",
  "Rails.application.root",
  "Rails.application.config.root",
  "config.root",
];

export interface LoadedRoutes {
  /** What was read so far. */
  reads(): RoutingReads;
  /** A routes file, with the files its code loads. */
  moduleOf(file: string): ModuleOps;
  /** The same for a file that code loads, or null when there is none at the path. */
  loadedBy(file: string): ModuleOps | null;
  /** The files that the code under `config/` adds to `config.paths["config/routes.rb"]`. */
  added(): AddedRoutesFiles;
}

export interface AddedRoutesFiles {
  readonly files: readonly string[];
  /** The files whose code adds routes files when suss can't read which, or can't find one of them. */
  readonly unreadIn: readonly string[];
}

export function loadedRoutesIn(
  railsRoot: string,
  routesFile = path.join(railsRoot, "config", "routes.rb"),
): LoadedRoutes {
  const reads = new RunReads();
  const functionsUnread: UnreadFunction[] = [];
  const setting: FolderSetting = {
    files: folderFilesFrom({ root: railsRoot, reads }),
    startsIn: railsRoot,
    folders: Object.fromEntries(ROOT_WORDS.map((word) => [word, railsRoot])),
    runsByName: new Map([["draw", drawDirectoryOf(routesFile)]]),
    noteUnread: (one) => {
      functionsUnread.push(one);
    },
  };
  const moduleOf = (file: string): ModuleOps => moduleOpsForFile(file, setting);
  const loadedBy = (file: string): ModuleOps | null => {
    if (!wouldBeInRepositoryOf(railsRoot, file)) {
      return null;
    }

    reads.file(file);
    return fs.existsSync(file) ? moduleOf(file) : null;
  };
  let added: AddedRoutesFiles | undefined;
  return {
    reads: () => ({
      files: reads.files,
      listings: reads.listings,
      functionsUnread,
    }),
    moduleOf,
    loadedBy,
    added: () => {
      added ??= addedUnder(path.join(railsRoot, "config"), setting);
      return added;
    },
  };
}

/** `config.paths["config/routes.rb"]`, the files Rails loads routes from. */
const ROUTES_FILES = { of: "paths", name: "config/routes.rb" };

/** The same list under its name in Rails 3, and the folder that `draw(:admin)` looks in. */
const OTHER_ROUTES_PATHS =
  /^[^#\n]*\bpaths(?:\.add\b\s*\(?\s*|\[\s*)["']config\/routes["']/m;

function addedUnder(config: string, setting: FolderSetting): AddedRoutesFiles {
  const files = new Set<string>();
  const unreadIn: string[] = [];
  for (const file of rubyFilesUnder(config)) {
    const written = fs.readFileSync(file, "utf8");
    const added = written.includes(ROUTES_FILES.name)
      ? filesAddedInFile(file, ROUTES_FILES, setting)
      : [];
    const isRead = added?.every((one) => fs.existsSync(one)) === true;
    if (!isRead || OTHER_ROUTES_PATHS.test(written)) {
      unreadIn.push(file);
      continue;
    }

    for (const one of added) {
      files.add(one);
    }
  }
  return { files: [...files], unreadIn };
}
