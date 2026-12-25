import type { Logger } from "typeorm";

export const statements: string[] = [];

const nothing = () => {};

export const sqlLog: Logger = {
  logQuery: (query) => {
    statements.push(query);
  },
  logQueryError: nothing,
  logQuerySlow: nothing,
  logSchemaBuild: nothing,
  logMigration: nothing,
  log: nothing,
};
