require "faraday"

BASE = "http://127.0.0.1:18765"

def create_mutation(method:, path:)
  lambda do |payload = nil|
    Faraday.public_send(method, "#{BASE}#{path.call(payload)}")
  end
end

ADD_ORDER = create_mutation(method: :post, path: ->(_) { "/orders" })
REMOVE_ORDER = create_mutation(method: :delete, path: ->(id) { "/orders/#{id}" })

def create_order
  ADD_ORDER.call
end

def delete_order
  REMOVE_ORDER.call(1)
end
