require "faraday"

class ApiClient
  def initialize(host:)
    @host = host
  end

  def load(**options)
    request(**options, method: :get)
  end

  def remove(**options)
    request(**options, method: :delete)
  end

  def request(endpoint:, method:)
    Faraday.public_send(method, get_url(endpoint))
  end

  def get_url(endpoint)
    "#{@host}#{endpoint}"
  end
end

module Client
  def self.configure(host:)
    @instance = ApiClient.new(host: host)
  end

  def self.instance
    @instance || raise("Call Client.configure first")
  end
end

Client.configure(host: "http://127.0.0.1:18765")

def orders
  Client.instance.load(endpoint: "/orders")
end

def delete_order
  Client.instance.remove(endpoint: "/orders/1")
end
