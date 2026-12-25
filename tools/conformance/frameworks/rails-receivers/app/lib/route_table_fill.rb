require_relative "route_table"

ROUTE_REGISTRY[:orders] = ->(router) do
  router.get("/table/orders", to: "receivers#table_orders")
end

ROUTE_REGISTRY[:users] = ->(router) do
  router.get("/table/users", to: "receivers#table_users")
end
