import { createBrowserRouter } from "react-router";

import {
  About,
  Home,
  Maps,
  NotFound,
  ParkLayout,
  SignUp,
  Trails,
} from "./pages";
import { joinWalk } from "./signUp";
import Trail, { loader as trailLoader } from "./trail";

export const router = createBrowserRouter([
  {
    path: "/",
    element: <ParkLayout />,
    children: [
      { index: true, element: <Home /> },
      { path: "about", element: <About /> },
      { path: "maps", Component: Maps },
      { path: "sign-up", element: <SignUp />, action: joinWalk },
      {
        path: "trails",
        children: [
          { index: true, element: <Trails /> },
          { path: ":trail", element: <Trail />, loader: trailLoader },
        ],
      },
      { path: "*", element: <NotFound /> },
    ],
  },
]);
