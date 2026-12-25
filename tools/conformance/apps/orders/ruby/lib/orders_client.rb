require "faraday"

class OrdersClient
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
    return response.body["quantity"] if response.status == 201

    raise "unexpected status #{response.status}"
  end

  def fetch_order(id)
    response = @http.get("/orders/#{id}")
    return nil if response.status == 404

    response.body["quantity"]
  end

  def place_order(quantity, express)
    path = express ? "/orders/express" : "/orders"
    response = @http.post(path, { quantity: quantity })
    raise "unexpected status #{response.status}" unless response.status == 201

    response.body["id"]
  end

  def order_exists(id)
    response = Faraday.head("/orders/#{id}")
    response.success?
  end
end
