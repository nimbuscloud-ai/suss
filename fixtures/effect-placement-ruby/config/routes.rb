Rails.application.routes.draw do
  resources :items, only: [:create, :update, :destroy]

  post "/locks/local", to: "locks#local"
  post "/locks/captured", to: "locks#captured"
  post "/locks/field", to: "locks#field"
  post "/locks/kept", to: "locks#kept"
end
