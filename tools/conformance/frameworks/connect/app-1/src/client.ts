import { Code, ConnectError, createPromiseClient } from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-node";

import { ExhibitService } from "./gen/museum_pb.js";

const transport = createConnectTransport({
  baseUrl: "http://127.0.0.1:3000",
  httpVersion: "1.1",
});

const exhibits = createPromiseClient(ExhibitService, transport);

export async function loadExhibit(id: string) {
  try {
    const exhibit = await exhibits.getExhibit({ id });
    return exhibit.title;
  } catch (err) {
    if (err instanceof ConnectError && err.code === Code.NotFound) {
      return null;
    }
    throw err;
  }
}

export async function loadExhibitsInWing(wing: string) {
  const response = await exhibits.listExhibits({ wing });
  return response.exhibits;
}

export async function bookPass(
  exhibitId: string,
  visitors: number,
  token: string,
) {
  try {
    const pass = await exhibits.reservePass(
      { exhibitId, visitors },
      { headers: { authorization: token } },
    );
    return pass.passId;
  } catch (err) {
    if (err instanceof ConnectError) {
      if (
        err.code === Code.InvalidArgument ||
        err.code === Code.Unauthenticated ||
        err.code === Code.PermissionDenied ||
        err.code === Code.AlreadyExists
      ) {
        return null;
      }
    }
    throw err;
  }
}

export async function retireExhibit(id: string) {
  try {
    const response = await exhibits.archiveExhibit({ id });
    return response.archived;
  } catch (err) {
    if (err instanceof ConnectError && err.code === Code.Unimplemented) {
      return false;
    }
    throw err;
  }
}

export async function fetchExhibitByGet(id: string) {
  const encoded = encodeURIComponent(JSON.stringify({ id }));
  const response = await fetch(
    `/museum.v1.ExhibitService/GetExhibit?connect=v1&encoding=json&message=${encoded}`,
  );
  if (response.status === 404) {
    return null;
  }

  if (response.status === 200) {
    const body = (await response.json()) as { title: string };
    return body.title;
  }

  throw new Error("Exhibit lookup failed");
}

export async function checkWingDesk(wing: string, token: string) {
  const response = await fetch("/rpc/museum.v1.TicketDeskService/CheckDesk", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-desk-token": token,
    },
    body: JSON.stringify({ wing }),
  });
  if (response.status === 401 || response.status === 500) {
    return false;
  }

  if (response.status === 200) {
    const body = (await response.json()) as { open: boolean };
    return body.open;
  }

  throw new Error("Unexpected desk status");
}
