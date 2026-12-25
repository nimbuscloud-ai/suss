Rails.application.routes.draw do
  get "/orders", to: "items#orders"
  get "/dynamic", to: "items#dynamic"
end
