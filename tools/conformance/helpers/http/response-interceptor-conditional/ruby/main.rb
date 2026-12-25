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

def load_item(flag)
  if flag
    method = :post
    url = "/admin/orders"
  else
    method = :get
    url = "/orders"
  end
  data = CLIENT.run_request(method, url, nil, nil)
  { "orderId" => data["orderId"], "status" => data["status"] }
end
