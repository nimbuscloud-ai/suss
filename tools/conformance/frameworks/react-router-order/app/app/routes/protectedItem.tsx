export async function loader() {
  return { protected: true };
}

export default function ProtectedItem() {
  return <p>Protected</p>;
}
