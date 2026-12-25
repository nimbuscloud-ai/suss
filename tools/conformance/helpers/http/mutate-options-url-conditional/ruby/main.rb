require "faraday"

BASE = "http://127.0.0.1:18765"

def request(options)
  options[:url] = "/api/v3" + options[:url]
  Faraday.new.run_request(options[:method], "#{BASE}#{options[:url]}", nil, nil)
end

def load_item(flag)
  if flag
    method = :post
    url = "/admin/orders"
  else
    method = :get
    url = "/orders"
  end
  request({ method: method, url: url })
end
