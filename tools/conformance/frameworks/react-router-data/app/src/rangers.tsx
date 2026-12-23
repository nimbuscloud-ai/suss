import {
  createBrowserRouter,
  createRoutesFromElements,
  Route,
} from "react-router";

import { RangersHome, RangersLayout, Report, Rota } from "./pages";

/** The rangers have a bundle of their own, written with route elements. */
export const rangersRouter = createBrowserRouter(
  createRoutesFromElements(
    <Route path="/rangers" element={<RangersLayout />}>
      <Route index element={<RangersHome />} />
      <Route path="rota" element={<Rota />} />
      <Route path="reports/:report" element={<Report />} />
    </Route>,
  ),
);
