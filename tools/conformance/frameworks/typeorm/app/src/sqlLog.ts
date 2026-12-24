import type { Logger } from "typeorm";

/** The statements TypeORM sent since the list was last emptied. */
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
