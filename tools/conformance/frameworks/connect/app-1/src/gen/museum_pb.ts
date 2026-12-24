import {
  type Message,
  MethodIdempotency,
  MethodKind,
  proto3,
  ScalarType,
} from "@bufbuild/protobuf";

export interface GetExhibitRequest extends Message<GetExhibitRequest> {
  id: string;
}
export const GetExhibitRequest = proto3.makeMessageType<GetExhibitRequest>(
  "museum.v1.GetExhibitRequest",
  [{ no: 1, name: "id", kind: "scalar", T: ScalarType.STRING }],
);

export interface Exhibit extends Message<Exhibit> {
  id: string;
  title: string;
  wing: string;
}
export const Exhibit = proto3.makeMessageType<Exhibit>("museum.v1.Exhibit", [
  { no: 1, name: "id", kind: "scalar", T: ScalarType.STRING },
  { no: 2, name: "title", kind: "scalar", T: ScalarType.STRING },
  { no: 3, name: "wing", kind: "scalar", T: ScalarType.STRING },
]);

export interface ListExhibitsRequest extends Message<ListExhibitsRequest> {
  wing: string;
}
export const ListExhibitsRequest = proto3.makeMessageType<ListExhibitsRequest>(
  "museum.v1.ListExhibitsRequest",
  [{ no: 1, name: "wing", kind: "scalar", T: ScalarType.STRING }],
);

export interface ListExhibitsResponse extends Message<ListExhibitsResponse> {
  exhibits: Exhibit[];
}
export const ListExhibitsResponse =
  proto3.makeMessageType<ListExhibitsResponse>(
    "museum.v1.ListExhibitsResponse",
    [{ no: 1, name: "exhibits", kind: "message", T: Exhibit, repeated: true }],
  );

export interface ReservePassRequest extends Message<ReservePassRequest> {
  exhibitId: string;
  visitors: number;
}
export const ReservePassRequest = proto3.makeMessageType<ReservePassRequest>(
  "museum.v1.ReservePassRequest",
  [
    { no: 1, name: "exhibit_id", kind: "scalar", T: ScalarType.STRING },
    { no: 2, name: "visitors", kind: "scalar", T: ScalarType.INT32 },
  ],
);

export interface ReservePassResponse extends Message<ReservePassResponse> {
  passId: string;
  visitors: number;
}
export const ReservePassResponse = proto3.makeMessageType<ReservePassResponse>(
  "museum.v1.ReservePassResponse",
  [
    { no: 1, name: "pass_id", kind: "scalar", T: ScalarType.STRING },
    { no: 2, name: "visitors", kind: "scalar", T: ScalarType.INT32 },
  ],
);

export interface ArchiveExhibitRequest extends Message<ArchiveExhibitRequest> {
  id: string;
}
export const ArchiveExhibitRequest =
  proto3.makeMessageType<ArchiveExhibitRequest>(
    "museum.v1.ArchiveExhibitRequest",
    [{ no: 1, name: "id", kind: "scalar", T: ScalarType.STRING }],
  );

export interface ArchiveExhibitResponse
  extends Message<ArchiveExhibitResponse> {
  archived: boolean;
}
export const ArchiveExhibitResponse =
  proto3.makeMessageType<ArchiveExhibitResponse>(
    "museum.v1.ArchiveExhibitResponse",
    [{ no: 1, name: "archived", kind: "scalar", T: ScalarType.BOOL }],
  );

export interface CheckDeskRequest extends Message<CheckDeskRequest> {
  wing: string;
}
export const CheckDeskRequest = proto3.makeMessageType<CheckDeskRequest>(
  "museum.v1.CheckDeskRequest",
  [{ no: 1, name: "wing", kind: "scalar", T: ScalarType.STRING }],
);

export interface CheckDeskResponse extends Message<CheckDeskResponse> {
  open: boolean;
  wing: string;
}
export const CheckDeskResponse = proto3.makeMessageType<CheckDeskResponse>(
  "museum.v1.CheckDeskResponse",
  [
    { no: 1, name: "open", kind: "scalar", T: ScalarType.BOOL },
    { no: 2, name: "wing", kind: "scalar", T: ScalarType.STRING },
  ],
);

export const ExhibitService = {
  typeName: "museum.v1.ExhibitService",
  methods: {
    getExhibit: {
      name: "GetExhibit",
      I: GetExhibitRequest,
      O: Exhibit,
      kind: MethodKind.Unary,
      idempotency: MethodIdempotency.NoSideEffects,
    },
    listExhibits: {
      name: "ListExhibits",
      I: ListExhibitsRequest,
      O: ListExhibitsResponse,
      kind: MethodKind.Unary,
    },
    reservePass: {
      name: "ReservePass",
      I: ReservePassRequest,
      O: ReservePassResponse,
      kind: MethodKind.Unary,
    },
    archiveExhibit: {
      name: "ArchiveExhibit",
      I: ArchiveExhibitRequest,
      O: ArchiveExhibitResponse,
      kind: MethodKind.Unary,
    },
  },
} as const;

export const TicketDeskService = {
  typeName: "museum.v1.TicketDeskService",
  methods: {
    checkDesk: {
      name: "CheckDesk",
      I: CheckDeskRequest,
      O: CheckDeskResponse,
      kind: MethodKind.Unary,
    },
  },
} as const;
