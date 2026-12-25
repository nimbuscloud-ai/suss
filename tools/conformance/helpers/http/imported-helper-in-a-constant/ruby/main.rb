require_relative "request"

LOAD = method(:request)

def orders
  LOAD.call("/orders")
end

def users
  LOAD.call("/users")
end
