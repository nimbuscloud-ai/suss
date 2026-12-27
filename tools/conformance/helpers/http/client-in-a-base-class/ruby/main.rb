require "faraday"

module Routes
  ORDERS = "/orders"

  def self.order_id(id)
    "/orders/#{id}"
  end
end

def safe(sender, url)
  sender.call(url)
rescue Faraday::Error
  nil
end

class Requests
  def initialize(client)
    @client = client
  end

  def load(url)
    @client.get(url)
  end

  def remove(url)
    safe(@client.method(:delete), url)
  end
end

class BaseApi
  def initialize(requests)
    @requests = requests
  end
end

class OrdersApi < BaseApi
  def orders
    @requests.load(Routes::ORDERS)
  end

  def delete_order(id)
    @requests.remove(Routes.order_id(id))
  end
end

API = OrdersApi.new(Requests.new(Faraday.new(url: "http://127.0.0.1:18765")))

def orders
  API.orders
end

def delete_order
  API.delete_order(1)
end
