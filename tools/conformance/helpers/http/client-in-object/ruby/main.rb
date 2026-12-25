require "faraday"

BASE = "http://127.0.0.1:18765"

class Requests
  def initialize(api)
    @api = api
  end

  def load(path)
    @api.get("#{BASE}#{path}")
  end
end

REQUESTS = Requests.new(Faraday.new)

def orders
  REQUESTS.load("/orders")
end

def users
  REQUESTS.load("/users")
end
