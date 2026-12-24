import type { FastifyReply, FastifyRequest } from "fastify";

export async function requireToken(
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (request.headers["x-token"] !== "ok") {
    return reply.code(401).send({ error: "token required" });
  }
}

export async function requireRole(
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (request.headers["x-role"] !== "admin") {
    return reply.code(403).send({ error: "admin role required" });
  }
}

export async function attachMember(request: FastifyRequest) {
  if (request.headers["x-member"] === "ada") {
    (request as FastifyRequest & { member?: string }).member = "ada";
  }
}

export async function checkMember(
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const member = (request as FastifyRequest & { member?: string }).member;
  if (!member) {
    return reply.code(401).send({ error: "no member" });
  }
}
