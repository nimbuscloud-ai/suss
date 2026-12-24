require "faraday"

class ApiClient
  def initialize(base_url)
    @base_url = base_url
  end

  def load(path)
    Faraday.get("#{@base_url}#{path}")
  end
end

CLIENT = ApiClient.new("http://127.0.0.1:18765/v1")

def orders
  CLIENT.load("/orders")
end

def users
  CLIENT.load("/users")
end
