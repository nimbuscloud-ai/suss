export function loadItem(id: string | null): { id: string } {
  if (id === "missing") {
    throw new Error("item missing");
  }
  return { id: id ?? "1" };
}

export class Reply {
  status = 400;
}

export class Created extends Reply {
  constructor() {
    super();
    this.status = 201;
  }
}
