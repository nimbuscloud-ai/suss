require "faraday"
require "json"

BASE = "http://127.0.0.1:18765"

class UnwrapBody < Faraday::Middleware
  def call(env)
    response = @app.call(env)
    JSON.parse(response.body)
  end
end

CLIENT = Faraday.new(url: BASE) do |f|
  f.use UnwrapBody
end

def orders
  data = CLIENT.get("/orders")
  { "orderId" => data["orderId"], "total" => data["total"] }
end

def users
  data = CLIENT.get("/users")
  { "userId" => data["userId"], "email" => data["email"] }
end
