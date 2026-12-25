require "faraday"

BASE = "http://127.0.0.1:18765"

def create_load(name, path)
  define_singleton_method(name) { Faraday.get("#{BASE}#{path}") }
end

create_load :orders, "/orders"
create_load :users, "/users"
