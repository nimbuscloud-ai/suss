/** A request through each HTTP client a pack reads. */

import aiohttpClient from "@suss/packs/aiohttp";
import axiosPack from "@suss/packs/axios";
import faradayClient from "@suss/packs/faraday";
import webFetchPack from "@suss/packs/fetch";
import heyApiPack from "@suss/packs/hey-api";
import httpxClient from "@suss/packs/httpx";
import netHttpClient from "@suss/packs/net-http";
import openapiFetchPack from "@suss/packs/openapi-fetch";
import requestsClient from "@suss/packs/requests";

import { commonjs, python, ruby, typescript } from "../language.js";
import { packageFiles } from "../library.js";
import { CALL_READERS } from "../readers.js";
import { callSeed, PYTHON_PACKAGE } from "./call.js";

import type { Language } from "../language.js";

const BASE = `"https://api.example.com"`;
// A second client's address ends in a path, because suss gives the path of a request and not its host.
const USERS_BASE = `"https://api.example.com/accounts"`;

const axiosSeed = (language: Language) =>
  callSeed({
    pack: "axios",
    language,
    read: CALL_READERS.typescript(axiosPack),
    library: packageFiles(
      "axios",
      `
export interface AxiosResponse { data: any; status: number; }
export interface AxiosInstance {
  get(url: string, config?: unknown): Promise<AxiosResponse>;
  post(url: string, data?: unknown, config?: unknown): Promise<AxiosResponse>;
}
export interface AxiosStatic extends AxiosInstance {
  create(config?: { baseURL?: string }): AxiosInstance;
}
declare const axios: AxiosStatic;
export default axios;
`,
    ),
    object: {
      name: "client",
      value: `axios.create({ baseURL: ${BASE} })`,
      imports: [{ from: "axios", whole: "axios" }],
      type: "AxiosInstance",
      typeImports: [
        { from: "axios", names: ["AxiosInstance"], typeOnly: true },
      ],
    },
    call: (client) => `${client}.get("/orders")`,
    // Axios binds the methods of an instance when it makes one.
    method: { name: "get", use: (get) => `${get}("/orders")`, isFree: true },
    second: {
      name: "users",
      value: `axios.create({ baseURL: ${USERS_BASE} })`,
      call: (users) => `${users}.get("/users")`,
    },
  });

const fetchSeed = callSeed({
  pack: "fetch",
  language: typescript,
  read: CALL_READERS.typescript(webFetchPack),
  object: {
    name: "send",
    value: "fetch",
    imports: [],
    type: "typeof fetch",
    isWrittenInTheCall: true,
  },
  call: (send) => `${send}("https://api.example.com/orders")`,
});

const openapiFetchSeed = callSeed({
  pack: "openapi-fetch",
  language: typescript,
  read: CALL_READERS.typescript(openapiFetchPack),
  library: packageFiles(
    "openapi-fetch",
    `
export interface Client {
  GET(path: string, init?: unknown): Promise<{ data?: unknown; error?: unknown; response: Response }>;
}
export default function createClient(options?: { baseUrl?: string }): Client;
`,
  ),
  object: {
    name: "client",
    value: `createClient({ baseUrl: ${BASE} })`,
    imports: [{ from: "openapi-fetch", whole: "createClient" }],
    type: "Client",
    typeImports: [{ from: "openapi-fetch", names: ["Client"], typeOnly: true }],
  },
  call: (client) => `${client}.GET("/orders")`,
  method: { name: "GET", use: (get) => `${get}("/orders")`, isFree: true },
  second: {
    name: "users",
    value: `createClient({ baseUrl: ${USERS_BASE} })`,
    call: (users) => `${users}.GET("/users")`,
  },
});

const heyApiSeed = callSeed({
  pack: "hey-api",
  language: typescript,
  read: CALL_READERS.typescript(heyApiPack),
  library: packageFiles(
    "@hey-api/client-fetch",
    `
export interface Client {
  get(options: { url: string }): Promise<{ data?: unknown; error?: unknown }>;
}
export declare function createClient(config?: { baseUrl?: string }): Client;
`,
  ),
  object: {
    name: "client",
    value: `createClient({ baseUrl: ${BASE} })`,
    imports: [{ from: "@hey-api/client-fetch", names: ["createClient"] }],
    type: "Client",
    typeImports: [
      { from: "@hey-api/client-fetch", names: ["Client"], typeOnly: true },
    ],
  },
  call: (client) => `${client}.get({ url: "/orders" })`,
  method: {
    name: "get",
    use: (get) => `${get}({ url: "/orders" })`,
    isFree: true,
  },
  second: {
    name: "users",
    value: `createClient({ baseUrl: ${USERS_BASE} })`,
    call: (users) => `${users}.get({ url: "/users" })`,
  },
});

const requestsSeed = callSeed({
  pack: "requests",
  language: python,
  read: CALL_READERS.python(requestsClient),
  library: PYTHON_PACKAGE,
  object: {
    name: "session",
    value: "requests.Session()",
    imports: [{ from: "requests" }],
    type: "requests.Session",
    typeImports: [{ from: "requests" }],
  },
  call: (session) => `${session}.get("https://api.example.com/orders")`,
  method: {
    name: "get",
    use: (get) => `${get}("https://api.example.com/orders")`,
  },
});

const httpxSeed = callSeed({
  pack: "httpx",
  language: python,
  read: CALL_READERS.python(httpxClient),
  library: PYTHON_PACKAGE,
  object: {
    name: "client",
    value: `httpx.Client(base_url=${BASE})`,
    imports: [{ from: "httpx" }],
    type: "httpx.Client",
    typeImports: [{ from: "httpx" }],
  },
  call: (client) => `${client}.get("/orders")`,
  method: { name: "get", use: (get) => `${get}("/orders")` },
  second: {
    name: "users",
    value: `httpx.Client(base_url=${USERS_BASE})`,
    call: (users) => `${users}.get("/users")`,
  },
});

const aiohttpSeed = callSeed({
  pack: "aiohttp",
  language: python,
  read: CALL_READERS.python(aiohttpClient),
  library: PYTHON_PACKAGE,
  object: {
    name: "session",
    value: `aiohttp.ClientSession(base_url=${BASE})`,
    imports: [{ from: "aiohttp" }],
    type: "aiohttp.ClientSession",
    typeImports: [{ from: "aiohttp" }],
    // A session needs a running event loop, so it can't be made when the file loads.
    isMadeInTheHandler: true,
  },
  call: (session) => `${session}.get("/orders")`,
  method: { name: "get", use: (get) => `${get}("/orders")` },
});

const faradaySeed = callSeed({
  pack: "faraday",
  language: ruby,
  read: CALL_READERS.ruby(faradayClient),
  object: {
    name: "client",
    value: `Faraday.new(url: ${BASE})`,
    imports: [{ from: "faraday" }],
  },
  call: (client) => `${client}.get("/orders")`,
  method: { name: "get", use: (get) => `${get}("/orders")` },
  second: {
    name: "users",
    value: `Faraday.new(url: ${USERS_BASE})`,
    // With a slash in front, Faraday leaves out the path in the client's address.
    call: (users) => `${users}.get("users")`,
  },
});

const netHttpSeed = callSeed({
  pack: "net-http",
  language: ruby,
  read: CALL_READERS.ruby(netHttpClient),
  object: {
    name: "client",
    value: `Net::HTTP.new("api.example.com")`,
    imports: [{ from: "net/http" }],
  },
  call: (client) => `${client}.get("/orders")`,
  method: { name: "get", use: (get) => `${get}("/orders")` },
});

export const CLIENT_SEEDS = [
  axiosSeed(typescript),
  axiosSeed(commonjs),
  fetchSeed,
  openapiFetchSeed,
  heyApiSeed,
  requestsSeed,
  httpxSeed,
  aiohttpSeed,
  faradaySeed,
  netHttpSeed,
];
