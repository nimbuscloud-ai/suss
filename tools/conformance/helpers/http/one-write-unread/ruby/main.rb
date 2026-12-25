require "faraday"

BASE = "http://127.0.0.1:18765"

def orders(given = nil)
  path = "/orders"
  if given
    path = given
  end
  Faraday.get("#{BASE}#{path}")
end
