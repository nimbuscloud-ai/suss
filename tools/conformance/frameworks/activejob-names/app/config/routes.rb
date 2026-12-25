Rails.application.routes.draw do
  post "/orders/ship", to: "orders#enqueue_ship"
  post "/orders/audit", to: "orders#enqueue_audit"
  post "/orders/billing", to: "orders#enqueue_billing"
end
