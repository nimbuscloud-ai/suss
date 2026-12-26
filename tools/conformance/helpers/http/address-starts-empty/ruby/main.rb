require "faraday"

BASE = "http://127.0.0.1:18765"

def orders(ready)
  url = nil
  if ready
    url = "#{BASE}/orders"
  end
  Faraday.get(url) if url
end
