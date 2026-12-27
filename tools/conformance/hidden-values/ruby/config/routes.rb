Rails.application.routes.draw do
  post "/secrets", to: "secrets#create"
  post "/readable", to: "secrets#readable"
  get "/accounts/:table", to: "secrets#accounts"
  post "/passed-on", to: "secrets#passed_on"
  post "/returned", to: "secrets#returned"
  post "/hooks/Readable-Path-Part-1", to: "secrets#hook"
  get "/admin", to: "secrets#admin"
end
