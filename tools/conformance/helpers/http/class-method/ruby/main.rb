require "faraday"

BASE = "http://127.0.0.1:18765"

class ApiClient
  def load(path)
    Faraday.get("#{BASE}#{path}")
  end
end

CLIENT = ApiClient.new

def orders
  CLIENT.load("/orders")
end

def users
  CLIENT.load("/users")
end
