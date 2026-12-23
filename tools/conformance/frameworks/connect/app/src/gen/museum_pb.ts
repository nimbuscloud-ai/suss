import {
  fileDesc,
  messageDesc,
  serviceDesc,
} from "@bufbuild/protobuf/codegenv2";

import type { Message } from "@bufbuild/protobuf";
import type {
  GenFile,
  GenMessage,
  GenService,
} from "@bufbuild/protobuf/codegenv2";

export const file_museum_v1_museum: GenFile = /*@__PURE__*/ fileDesc(
  "ChZtdXNldW0vdjEvbXVzZXVtLnByb3RvEgltdXNldW0udjEiIwoRR2V0RXhoaWJpdFJlcXVlc3QSDgoCaWQYASABKAlSAmlkIkMKB0V4aGliaXQSDgoCaWQYASABKAlSAmlkEhQKBXRpdGxlGAIgASgJUgV0aXRsZRISCgR3aW5nGAMgASgJUgR3aW5nIikKE0xpc3RFeGhpYml0c1JlcXVlc3QSEgoEd2luZxgBIAEoCVIEd2luZyJGChRMaXN0RXhoaWJpdHNSZXNwb25zZRIuCghleGhpYml0cxgBIAMoCzISLm11c2V1bS52MS5FeGhpYml0UghleGhpYml0cyJPChJSZXNlcnZlUGFzc1JlcXVlc3QSHQoKZXhoaWJpdF9pZBgBIAEoCVIJZXhoaWJpdElkEhoKCHZpc2l0b3JzGAIgASgFUgh2aXNpdG9ycyJKChNSZXNlcnZlUGFzc1Jlc3BvbnNlEhcKB3Bhc3NfaWQYASABKAlSBnBhc3NJZBIaCgh2aXNpdG9ycxgCIAEoBVIIdmlzaXRvcnMiJwoVQXJjaGl2ZUV4aGliaXRSZXF1ZXN0Eg4KAmlkGAEgASgJUgJpZCI0ChZBcmNoaXZlRXhoaWJpdFJlc3BvbnNlEhoKCGFyY2hpdmVkGAEgASgIUghhcmNoaXZlZCImChBDaGVja0Rlc2tSZXF1ZXN0EhIKBHdpbmcYASABKAlSBHdpbmciOwoRQ2hlY2tEZXNrUmVzcG9uc2USEgoEb3BlbhgBIAEoCFIEb3BlbhISCgR3aW5nGAIgASgJUgR3aW5nMssCCg5FeGhpYml0U2VydmljZRJDCgpHZXRFeGhpYml0EhwubXVzZXVtLnYxLkdldEV4aGliaXRSZXF1ZXN0GhIubXVzZXVtLnYxLkV4aGliaXQiA5ACARJPCgxMaXN0RXhoaWJpdHMSHi5tdXNldW0udjEuTGlzdEV4aGliaXRzUmVxdWVzdBofLm11c2V1bS52MS5MaXN0RXhoaWJpdHNSZXNwb25zZRJMCgtSZXNlcnZlUGFzcxIdLm11c2V1bS52MS5SZXNlcnZlUGFzc1JlcXVlc3QaHi5tdXNldW0udjEuUmVzZXJ2ZVBhc3NSZXNwb25zZRJVCg5BcmNoaXZlRXhoaWJpdBIgLm11c2V1bS52MS5BcmNoaXZlRXhoaWJpdFJlcXVlc3QaIS5tdXNldW0udjEuQXJjaGl2ZUV4aGliaXRSZXNwb25zZTJbChFUaWNrZXREZXNrU2VydmljZRJGCglDaGVja0Rlc2sSGy5tdXNldW0udjEuQ2hlY2tEZXNrUmVxdWVzdBocLm11c2V1bS52MS5DaGVja0Rlc2tSZXNwb25zZWIGcHJvdG8z",
);

export type GetExhibitRequest = Message<"museum.v1.GetExhibitRequest"> & {
  id: string;
};
export const GetExhibitRequestSchema: GenMessage<GetExhibitRequest> =
  /*@__PURE__*/ messageDesc(file_museum_v1_museum, 0);

export type Exhibit = Message<"museum.v1.Exhibit"> & {
  id: string;
  title: string;
  wing: string;
};
export const ExhibitSchema: GenMessage<Exhibit> = /*@__PURE__*/ messageDesc(
  file_museum_v1_museum,
  1,
);

export type ListExhibitsRequest = Message<"museum.v1.ListExhibitsRequest"> & {
  wing: string;
};
export const ListExhibitsRequestSchema: GenMessage<ListExhibitsRequest> =
  /*@__PURE__*/ messageDesc(file_museum_v1_museum, 2);

export type ListExhibitsResponse = Message<"museum.v1.ListExhibitsResponse"> & {
  exhibits: Exhibit[];
};
export const ListExhibitsResponseSchema: GenMessage<ListExhibitsResponse> =
  /*@__PURE__*/ messageDesc(file_museum_v1_museum, 3);

export type ReservePassRequest = Message<"museum.v1.ReservePassRequest"> & {
  exhibitId: string;
  visitors: number;
};
export const ReservePassRequestSchema: GenMessage<ReservePassRequest> =
  /*@__PURE__*/ messageDesc(file_museum_v1_museum, 4);

export type ReservePassResponse = Message<"museum.v1.ReservePassResponse"> & {
  passId: string;
  visitors: number;
};
export const ReservePassResponseSchema: GenMessage<ReservePassResponse> =
  /*@__PURE__*/ messageDesc(file_museum_v1_museum, 5);

export type ArchiveExhibitRequest =
  Message<"museum.v1.ArchiveExhibitRequest"> & {
    id: string;
  };
export const ArchiveExhibitRequestSchema: GenMessage<ArchiveExhibitRequest> =
  /*@__PURE__*/ messageDesc(file_museum_v1_museum, 6);

export type ArchiveExhibitResponse =
  Message<"museum.v1.ArchiveExhibitResponse"> & {
    archived: boolean;
  };
export const ArchiveExhibitResponseSchema: GenMessage<ArchiveExhibitResponse> =
  /*@__PURE__*/ messageDesc(file_museum_v1_museum, 7);

export type CheckDeskRequest = Message<"museum.v1.CheckDeskRequest"> & {
  wing: string;
};
export const CheckDeskRequestSchema: GenMessage<CheckDeskRequest> =
  /*@__PURE__*/ messageDesc(file_museum_v1_museum, 8);

export type CheckDeskResponse = Message<"museum.v1.CheckDeskResponse"> & {
  open: boolean;
  wing: string;
};
export const CheckDeskResponseSchema: GenMessage<CheckDeskResponse> =
  /*@__PURE__*/ messageDesc(file_museum_v1_museum, 9);

export const ExhibitService: GenService<{
  getExhibit: {
    methodKind: "unary";
    input: typeof GetExhibitRequestSchema;
    output: typeof ExhibitSchema;
  };
  listExhibits: {
    methodKind: "unary";
    input: typeof ListExhibitsRequestSchema;
    output: typeof ListExhibitsResponseSchema;
  };
  reservePass: {
    methodKind: "unary";
    input: typeof ReservePassRequestSchema;
    output: typeof ReservePassResponseSchema;
  };
  archiveExhibit: {
    methodKind: "unary";
    input: typeof ArchiveExhibitRequestSchema;
    output: typeof ArchiveExhibitResponseSchema;
  };
}> = /*@__PURE__*/ serviceDesc(file_museum_v1_museum, 0);

export const TicketDeskService: GenService<{
  checkDesk: {
    methodKind: "unary";
    input: typeof CheckDeskRequestSchema;
    output: typeof CheckDeskResponseSchema;
  };
}> = /*@__PURE__*/ serviceDesc(file_museum_v1_museum, 1);
