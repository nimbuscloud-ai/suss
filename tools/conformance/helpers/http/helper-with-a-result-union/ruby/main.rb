require "faraday"
require "json"

BASE = "http://127.0.0.1:18765"

def safe_get(path)
  response = Faraday.get("#{BASE}#{path}")
  { ok: true, response: response }
rescue Faraday::Error => error
  { ok: false, error: error }
end

def orders
  result = safe_get("/orders")
  return result[:error] ? nil : nil unless result[:ok]
  return nil if result[:response].status == 404

  body = JSON.parse(result[:response].body)
  { "orderId" => body["orderId"], "total" => body["total"] }
end

def users
  result = safe_get("/users")
  return result[:error] ? nil : nil unless result[:ok]
  return nil if result[:response].status == 404

  body = JSON.parse(result[:response].body)
  { "userId" => body["userId"], "email" => body["email"] }
end
