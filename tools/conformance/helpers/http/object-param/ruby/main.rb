require "faraday"

BASE = "http://127.0.0.1:18765"

def load(opts)
  Faraday.get("#{BASE}#{opts[:path]}")
end

def orders
  load({ path: "/orders" })
end

def users
  load({ path: "/users" })
end
