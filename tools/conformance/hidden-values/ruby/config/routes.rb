Rails.application.routes.draw do
  post "/secrets", to: "secrets#create"
  post "/readable", to: "secrets#readable"
  get "/accounts/:table", to: "secrets#accounts"
end
