export async function loader() {
  return { secret: true };
}

export default function NestedSecret() {
  return <p>Secret</p>;
}
