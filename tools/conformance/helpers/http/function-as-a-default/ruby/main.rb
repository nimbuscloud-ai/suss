require "faraday"

BASE = "http://127.0.0.1:18765"

def plain(path)
  Faraday.get("#{BASE}#{path}")
end

def prefixed(path)
  Faraday.get("#{BASE}/v2#{path}")
end

def with_default(path, fn = method(:plain))
  fn.call(path)
end

def orders
  with_default("/orders")
end

def users
  with_default("/users", method(:prefixed))
end
