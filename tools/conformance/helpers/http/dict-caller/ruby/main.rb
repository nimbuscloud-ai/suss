require "faraday"

BASE = "http://127.0.0.1:18765"

def load(path)
  Faraday.get("#{BASE}#{path}")
end

def skip(path)
  nil
end

ACTIONS = { "load" => method(:load), "skip" => method(:skip) }

def orders
  load("/orders")
end

def users(action)
  ACTIONS[action].call("/users")
end
