/**
 * The project's own mutator, the function orval's config names, which
 * the generated operations call with an axios config.
 */

import Axios from "axios";

import type { AxiosRequestConfig } from "axios";

const INSTANCE = Axios.create({ baseURL: "/api" });

export const apiaryInstance = <T>(config: AxiosRequestConfig): Promise<T> => {
  return INSTANCE({ ...config }).then(({ data }) => data as T);
};
