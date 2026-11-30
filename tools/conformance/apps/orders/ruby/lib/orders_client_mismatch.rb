require "faraday"

class OrdersClientMismatch
  BASE = ENV.fetch("ORDERS_URL", "http://localhost:8080")

  def initialize
    @http = Faraday.new(url: BASE) do |f|
      f.request :json
      f.response :json
    end
  end

  def create_order(quantity)
    response = @http.post("/orders", { quantity: quantity })
    return nil if response.status == 400
    return response.body["qty"] if response.status == 201

    raise "unexpected status #{response.status}"
  end
end
