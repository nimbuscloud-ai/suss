require "faraday"

BASE = "http://127.0.0.1:18765"

def request(path)
  Faraday.get("#{BASE}#{path}")
end
