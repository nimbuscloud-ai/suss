Rails.application.routes.draw do
  post "/orders", to: "orders#create"
  post "/orders/express", to: "orders#create_express"
  get "/orders/:id", to: "orders#show"
end
