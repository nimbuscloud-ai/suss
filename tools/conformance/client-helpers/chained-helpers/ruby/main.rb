require "faraday"

BASE = "http://127.0.0.1:18765"

def send_get(path)
  Faraday.get("#{BASE}#{path}")
end

def api_get(path)
  send_get("/api#{path}")
end

def orders
  api_get("/orders")
end

def users
  api_get("/users")
end
