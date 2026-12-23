import { Form, Outlet } from "react-router";

export function ParkLayout() {
  return <Outlet />;
}

export function Home() {
  return <h1>Northside Park</h1>;
}

export function About() {
  return <h1>About the park</h1>;
}

export function Maps() {
  return <h1>Maps</h1>;
}

export function SignUp() {
  return (
    <Form method="post">
      <input name="name" />
    </Form>
  );
}

export function Trails() {
  return <h1>Trails</h1>;
}

export function NotFound() {
  return <h1>There is no path here</h1>;
}

export function RangersLayout() {
  return <Outlet />;
}

export function RangersHome() {
  return <h1>Rangers</h1>;
}

export function Rota() {
  return <h1>Rota</h1>;
}

export function Report() {
  return <h1>Report</h1>;
}
