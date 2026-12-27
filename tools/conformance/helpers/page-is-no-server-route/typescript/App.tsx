import { BrowserRouter, Route, Routes } from "react-router";

function OrderPage() {
  return <p>One order</p>;
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/orders/:id" element={<OrderPage />} />
      </Routes>
    </BrowserRouter>
  );
}
