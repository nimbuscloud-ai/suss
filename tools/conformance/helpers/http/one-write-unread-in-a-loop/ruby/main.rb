require "faraday"

BASE = "http://127.0.0.1:18765"

def orders(given = [])
  path = "/orders"
  given.each do |next_path|
    path = next_path
  end
  Faraday.get("#{BASE}#{path}")
end
