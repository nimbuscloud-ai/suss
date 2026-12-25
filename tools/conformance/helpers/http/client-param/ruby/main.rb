require "faraday"

BASE = "http://127.0.0.1:18765"

CLIENT = Faraday.new

def load(api, path)
  api.get("#{BASE}#{path}")
end

def orders
  load(CLIENT, "/orders")
end

def users
  load(CLIENT, "/users")
end
