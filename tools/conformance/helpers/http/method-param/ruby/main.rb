require "faraday"

BASE = "http://127.0.0.1:18765"

def send_request(verb, path)
  Faraday.new.run_request(verb, "#{BASE}#{path}", nil, nil)
end

def create_order
  send_request(:post, "/orders")
end

def delete_order
  send_request(:delete, "/orders/1")
end
