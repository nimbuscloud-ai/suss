require "faraday"

BASE = "http://127.0.0.1:18765"

def request(options)
  options[:url] = "/api/v3" + options[:url]
  Faraday.new.run_request(options.fetch(:method, :get), "#{BASE}#{options[:url]}", nil, nil)
end

def orders
  request({ url: "/orders" })
end

def users
  request({ url: "/users" })
end
