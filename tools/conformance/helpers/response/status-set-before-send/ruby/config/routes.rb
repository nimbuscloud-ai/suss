Rails.application.routes.draw do
  get "/orders", to: "items#orders"
  get "/users", to: "items#users"
end
