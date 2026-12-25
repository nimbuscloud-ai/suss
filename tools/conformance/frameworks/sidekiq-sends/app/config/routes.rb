Rails.application.routes.draw do
  post "/orders/pack", to: "orders#enqueue_pack"
  post "/orders/route", to: "orders#enqueue_route"
  post "/orders/built", to: "orders#enqueue_built"
end
