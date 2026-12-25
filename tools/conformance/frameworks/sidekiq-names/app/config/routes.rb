Rails.application.routes.draw do
  post "/orders/ship", to: "orders#enqueue_ship"
  post "/orders/pack", to: "orders#enqueue_pack"
  post "/orders/invoice", to: "orders#enqueue_invoice"
end
