require "faraday"

BASE = "http://127.0.0.1:18765"

def load(resource, id)
  Faraday.get("#{BASE}/#{resource}/#{id}")
end

def order
  load("orders", "42")
end

def user
  load("users", "7")
end
