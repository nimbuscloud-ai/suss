import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyResultV2,
} from "aws-lambda";

export const handler = async (
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyResultV2> => {
  if (!event.headers.authorization) {
    return {
      statusCode: 401,
      body: JSON.stringify({ error: "Sign in first" }),
    };
  }

  if (event.requestContext.http.method === "POST") {
    return { statusCode: 201, body: JSON.stringify({ ticket: "t2" }) };
  }

  const id = event.pathParameters?.id;
  if (id !== "t1") {
    return { statusCode: 404, body: JSON.stringify({ error: "Not here" }) };
  }

  return { statusCode: 200, body: JSON.stringify({ id, name: "Umbrella" }) };
};
