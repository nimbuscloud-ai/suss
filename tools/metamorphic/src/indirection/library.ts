/**
 * The type declarations a client library ships, as files of an
 * in-memory project. Each seed declares the few names it uses, so no
 * package has to be installed.
 */
export function packageFiles(
  name: string,
  declarations: string,
): Readonly<Record<string, string>> {
  return {
    [`/node_modules/${name}/package.json`]: JSON.stringify({
      name,
      types: "index.d.ts",
    }),
    [`/node_modules/${name}/index.d.ts`]: declarations,
  };
}

export const EXPRESS_FILES = packageFiles(
  "express",
  `
declare namespace express {
  export interface Request {
    headers: Record<string, string | undefined>;
    query: Record<string, string | undefined>;
    params: Record<string, string>;
    body: any;
  }
  export interface Response {
    status(code: number): Response;
    json(body: unknown): Response;
    send(body?: unknown): Response;
  }
  export interface NextFunction { (error?: unknown): void; }
  export interface RequestHandler { (req: Request, res: Response, next: NextFunction): void; }
  export interface ErrorRequestHandler { (error: any, req: Request, res: Response, next: NextFunction): void; }
  export interface IRouter {
    use(...handlers: Array<RequestHandler | ErrorRequestHandler | IRouter>): this;
    use(path: string, ...handlers: Array<RequestHandler | IRouter>): this;
    get(path: string, ...handlers: RequestHandler[]): this;
  }
  export interface Router extends IRouter, RequestHandler {}
  export interface Express extends IRouter { listen(port: number): void; }
  export function Router(): Router;
}
declare function express(): express.Express;
export = express;
`,
);

export const PG_FILES = packageFiles(
  "pg",
  `
export interface QueryResult { rows: any[]; }
export declare class Pool {
  constructor(config?: unknown);
  query(text: string, values?: unknown[]): Promise<QueryResult>;
}
`,
);

export const BULLMQ_FILES = packageFiles(
  "bullmq",
  `
export declare class Queue {
  constructor(name: string, options?: unknown);
  add(name: string, data: unknown): Promise<unknown>;
}
`,
);
