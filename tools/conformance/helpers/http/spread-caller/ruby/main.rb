require "faraday"

BASE = "http://127.0.0.1:18765"

def load(path)
  Faraday.get("#{BASE}#{path}")
end

def orders
  load("/orders")
end

def users
  args = ["/users"]
  load(*args)
end
