require "faraday"

BASE = "http://127.0.0.1:18765"

def load(path)
  Faraday.get("#{BASE}#{path}")
end

def load_item(flag)
  path = if flag
           "/orders"
         else
           "/invoices"
         end
  load(path)
end
