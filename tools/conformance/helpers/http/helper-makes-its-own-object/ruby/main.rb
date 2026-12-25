require "faraday"
require "json"

BASE = "http://127.0.0.1:18765"

def get_json(path)
  response = Faraday.get("#{BASE}#{path}")
  { data: JSON.parse(response.body), status: response.status }
end

def orders
  result = get_json("/orders")
  return nil if result[:status] == 404

  order = result[:data]
  { "orderId" => order["orderId"], "total" => order["total"] }
end

def users
  result = get_json("/users")
  return nil if result[:status] == 404

  user = result[:data]
  { "userId" => user["userId"], "email" => user["email"] }
end
