require_relative "request"

API = { get: method(:request) }

def orders
  API[:get].call("/orders")
end

def users
  API[:get].call("/users")
end
