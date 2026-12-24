/**
 * Finds the SAM template or Serverless Framework service file above a
 * source file and indexes its functions' handlers by module path, so
 * discovery can map a handler export back to the routes that reach it.
 *
 * @suss/manifest-aws parses a template and its nested stacks, and
 * @suss/contract-serverless rewrites a service file as the same SAM
 * resources, so both are indexed the same way and give the same logical
 * ids the declared side gives. This module walks up the filesystem to
 * the manifest and turns `CodeUri` and `Handler` into an absolute module
 * path.
 */

import fs from "node:fs";
import path from "node:path";

import {
  loadServerlessDocument,
  SERVICE_FILE_NAMES,
  translateService,
} from "@suss/contract-serverless";
import {
  type AppSyncResolverBinding,
  loadTemplateTree,
  qualifiedLogicalId,
  readAppSyncResolvers,
  readResourceLines,
  readServerlessFunctions,
  type ServerlessHttpRoute,
  type ServerlessNonHttpEvent,
  type TemplateTree,
  unfollowedStackMessage,
} from "@suss/manifest-aws";

/** A Serverless::Function's handler and the events that reach it. */
export interface HandlerEntry {
  /**
   * The function's logical id, qualified by the stack path that reaches
   * its document, so a function declared in a nested stack points at the
   * same deployed Lambda the declared side does.
   */
  functionLogicalId: string;
  /**
   * GraphQL fields this handler serves, when the same template declares
   * an AppSync API that routes them here. Empty for a handler nothing
   * in the graph points at.
   */
  graphqlFields: Array<{ typeName: string; fieldName: string }>;
  handler: string;
  /** The function the handler points at, in its language's spelling, as `parseHandler` splits it. */
  exportName: string;
  httpRoutes: ServerlessHttpRoute[];
  nonHttpEvents: ServerlessNonHttpEvent[];
  /** The `Runtime` the template states, such as `nodejs20.x`. */
  runtime?: string;
  codeElsewhere?: true;
  /** The document that declares the function, and the line of its logical id. */
  manifest: string;
  line?: number;
  /** Every module path the function can be in. */
  modules: readonly string[];
}

/** Map from an absolute, extension-less module path to the handlers it backs. */
export type HandlerIndex = Map<string, HandlerEntry[]>;

// SAM's default template filenames, in the order the CLI resolves them,
// then the Serverless Framework's. A directory with both is read as SAM.
const TEMPLATE_NAMES = [
  "template.yaml",
  "template.yml",
  "template.json",
  ...SERVICE_FILE_NAMES,
];

const isServiceFile = (file: string): boolean =>
  (SERVICE_FILE_NAMES as readonly string[]).includes(path.basename(file));

/**
 * The manifest as SAM documents. A service file becomes one document,
 * its functions block rewritten as SAM resources, the same rewrite the
 * declared side reads, so the logical ids agree.
 */
function manifestTree(manifestPath: string): TemplateTree {
  if (!isServiceFile(manifestPath)) {
    return loadTemplateTree(manifestPath);
  }
  const translated = translateService(loadServerlessDocument(manifestPath));
  return {
    documents: [
      {
        path: path.resolve(manifestPath),
        stackPath: [],
        template: translated.functions,
        resourceLines: readResourceLines(
          fs.readFileSync(manifestPath, "utf-8"),
          "functions",
        ),
        parameterTargets: new Map(),
      },
    ],
    unfollowed: [],
  };
}

/**
 * Every absolute module path a handler's module can be. Python writes a
 * package path with dots (`orders.app.handler`), so the dotted last
 * segment is also read as directories.
 */
function modulePathsOf(resolvedModule: string): string[] {
  const directory = path.dirname(resolvedModule);
  const base = path.basename(resolvedModule);
  if (!base.includes(".")) {
    return [resolvedModule];
  }
  return [resolvedModule, path.join(directory, ...base.split("."))];
}

// A run reads a handful of templates for thousands of source files, so
// these stay memoized for the process. Walking and parsing per file would
// dominate the run. `clearTemplateCache` resets them between tests.
const dirToTemplate = new Map<string, string | null>();
const templateToIndex = new Map<string, HandlerIndex>();
// Every document a template's index was read from, the nested stacks it
// embeds included, so the cache key can hash all of them.
const templateToDocuments = new Map<string, string[]>();

export function clearTemplateCache(): void {
  dirToTemplate.clear();
  templateToIndex.clear();
  templateToDocuments.clear();
}

/**
 * Every directory on the way up is memoized to the result, so sibling
 * files under the same service need one map lookup.
 */
function findTemplate(startDir: string): string | null {
  const chain: string[] = [];
  let dir = startDir;
  while (true) {
    const cached = dirToTemplate.get(dir);
    if (cached !== undefined) {
      for (const d of chain) {
        dirToTemplate.set(d, cached);
      }
      return cached;
    }
    chain.push(dir);

    const found =
      TEMPLATE_NAMES.map((name) => path.join(dir, name)).find((candidate) =>
        fs.existsSync(candidate),
      ) ?? null;
    if (found !== null) {
      for (const d of chain) {
        dirToTemplate.set(d, found);
      }
      return found;
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      for (const d of chain) {
        dirToTemplate.set(d, null);
      }
      return null;
    }
    dir = parent;
  }
}

/**
 * A malformed template is reported on stderr and cached as an empty
 * index, so one bad manifest does not stop the extraction.
 */
function indexForTemplate(templatePath: string): HandlerIndex {
  const cached = templateToIndex.get(templatePath);
  if (cached !== undefined) {
    return cached;
  }

  const index: HandlerIndex = new Map();
  const documents = new Set<string>([templatePath]);
  try {
    const tree = manifestTree(templatePath);
    for (const document of tree.documents) {
      documents.add(document.path);
    }
    for (const stack of tree.unfollowed) {
      process.stderr.write(
        `[suss] aws-lambda: ${unfollowedStackMessage(stack)}\n`,
      );
      // A missing or broken child still goes into the cache key, so the
      // run after somebody fixes it reads the fix.
      if (stack.templatePath !== null) {
        documents.add(stack.templatePath);
      }
    }
    for (const document of tree.documents) {
      // A child's CodeUri is relative to the child's own file, and its
      // AppSync resolvers refer to resources in the same document.
      const templateDir = path.dirname(document.path);
      const fieldsByFunction = groupFieldsByFunction(
        readAppSyncResolvers(document.template),
      );
      for (const fn of readServerlessFunctions(document.template)) {
        if (fn.codeUri === null) {
          continue;
        }

        const resolvedModule = path.resolve(
          templateDir,
          fn.codeUri,
          fn.modulePath,
        );
        const modules = modulePathsOf(resolvedModule);
        const line = document.resourceLines.get(fn.logicalId);
        const entry: HandlerEntry = {
          functionLogicalId: qualifiedLogicalId(
            document.stackPath,
            fn.logicalId,
          ),
          graphqlFields: fieldsByFunction.get(fn.logicalId) ?? [],
          handler: fn.handler,
          exportName: fn.exportName,
          httpRoutes: fn.httpRoutes,
          nonHttpEvents: fn.nonHttpEvents,
          ...(fn.runtime === undefined ? {} : { runtime: fn.runtime }),
          ...(fn.codeElsewhere === undefined ? {} : { codeElsewhere: true }),
          manifest: document.path,
          ...(line === undefined ? {} : { line }),
          modules,
        };
        for (const modulePath of modules) {
          index.set(modulePath, [...(index.get(modulePath) ?? []), entry]);
        }
      }
    }
  } catch (err) {
    process.stderr.write(
      `[suss] aws-lambda: failed to read ${templatePath}: ${
        err instanceof Error ? err.message : String(err)
      }\n`,
    );
  }

  templateToIndex.set(templatePath, index);
  templateToDocuments.set(templatePath, [...documents]);
  return index;
}

function toModulePath(filePath: string): string {
  const resolved = path.resolve(filePath);
  const ext = path.extname(resolved);
  return ext === "" ? resolved : resolved.slice(0, -ext.length);
}

/**
 * A Lambda can back more than one field, and a field can run more than
 * one Lambda, so this is many to many in both directions.
 */
function groupFieldsByFunction(
  bindings: AppSyncResolverBinding[],
): Map<string, Array<{ typeName: string; fieldName: string }>> {
  const out = new Map<string, Array<{ typeName: string; fieldName: string }>>();
  for (const binding of bindings) {
    for (const logicalId of binding.lambdaFunctionLogicalIds) {
      const fields = out.get(logicalId) ?? [];
      fields.push({ typeName: binding.typeName, fieldName: binding.fieldName });
      out.set(logicalId, fields);
    }
  }
  return out;
}

/**
 * The handlers the nearest template declares for this source file, or an
 * empty array when no template covers it. A handler matches when its
 * `CodeUri` and `Handler` module resolve to the file's path without its
 * extension.
 */
export function handlersForFile(filePath: string): HandlerEntry[] {
  const templatePath = findTemplate(path.dirname(path.resolve(filePath)));
  if (templatePath === null) {
    return [];
  }
  const index = indexForTemplate(templatePath);
  return index.get(toModulePath(filePath)) ?? [];
}

/** The template or service file above each of these files. */
function templatesAbove(files: readonly string[]): Set<string> {
  return new Set(
    files.flatMap(
      (file) => findTemplate(path.dirname(path.resolve(file))) ?? [],
    ),
  );
}

/**
 * Every handler these files' templates declare for a runtime, `nodejs` or
 * `python`, each from the template nearest to it. One with no runtime
 * counts when the files include the one it should be in.
 */
export function handlersOver(
  files: readonly string[],
  runtime: string,
): HandlerEntry[] {
  const present = new Set(files.map(toModulePath));
  const entries = [...templatesAbove(files)].flatMap((template) =>
    [...indexForTemplate(template).values()]
      .flat()
      .filter(({ modules }) =>
        modules.some((one) => findTemplate(path.dirname(one)) === template),
      ),
  );
  return [...new Set(entries)].filter(
    (entry) =>
      entry.codeElsewhere !== true &&
      (entry.runtime === undefined
        ? entry.modules.some((module) => present.has(module))
        : entry.runtime.startsWith(runtime)),
  );
}

/**
 * Every template the run will read for these files: the one each file
 * resolves to, plus the nested stacks that template embeds. The adapter
 * hashes them into the cache key, so a template edited between two runs
 * gets read again instead of the first run's answer coming back.
 *
 * This walks and parses the same templates discovery is about to, and
 * both are memoized for the process, so the second pass costs nothing.
 */
export function templatesForFiles(files: readonly string[]): string[] {
  const documents = new Set<string>();
  for (const root of templatesAbove(files)) {
    indexForTemplate(root);
    for (const document of templateToDocuments.get(root) ?? [root]) {
      documents.add(document);
    }
  }
  return [...documents];
}
