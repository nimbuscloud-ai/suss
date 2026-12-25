require "faraday"

BASE = "http://127.0.0.1:18765"

def safe(request, path)
  request.call("#{BASE}#{path}")
rescue Faraday::Error
  nil
end

def health
  Faraday.get("#{BASE}/health")
end

def orders
  safe(Faraday.method(:get), "/orders")
end

def users
  safe(Faraday.method(:get), "/users")
end
