import { parentPort, workerData } from "node:worker_threads";

import { register } from "tsx/esm/api";

register();
const { accountForProject, createCallAccountingProject } = await import(
  "./callAccounting.ts"
);

const files = workerData;
const project = createCallAccountingProject(files);
const sourceFiles = project.getSourceFiles();
const results = accountForProject(sourceFiles);
parentPort?.postMessage({ results, filesRead: sourceFiles.length });
