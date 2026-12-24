require "faraday"

BASE = "http://127.0.0.1:18765"

def load(path = "/items")
  Faraday.get("#{BASE}#{path}")
end

def default_items
  load
end

def orders
  load("/orders")
end
