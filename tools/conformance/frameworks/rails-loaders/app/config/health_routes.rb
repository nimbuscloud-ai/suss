Rails.application.routes.draw do
  get "/health", to: "museum#health"
end
