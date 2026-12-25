export async function getCastAsAny() {
  const response = await fetch("/cast/as-any");
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getCastNonNull() {
  const response = await fetch("/cast/non-null");
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getCastBracket() {
  const response = await fetch("/cast/bracket");
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getHelperDot() {
  const response = await fetch("/helper/dot");
  return response.json();
}

export async function getHelperDestructured() {
  const response = await fetch("/helper/destructured");
  return response.json();
}

export async function getClassMemberItem() {
  const response = await fetch("/class-member/item");
  return response.json();
}

export async function getTableOrders() {
  const response = await fetch("/table/orders");
  return response.json();
}

export async function getTableUsers() {
  const response = await fetch("/table/users");
  return response.json();
}

export async function getChoiceItem() {
  const response = await fetch("/choice/item");
  if (response.status === 201) {
    return response.json();
  }
  return response.json();
}
