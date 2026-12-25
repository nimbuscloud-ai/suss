require "faraday"

BASE = "http://127.0.0.1:18765"

def request(path)
  Faraday.get("#{BASE}#{path}")
end

LOAD = method(:request)

def orders
  LOAD.call("/orders")
end

def users
  LOAD.call("/users")
end
