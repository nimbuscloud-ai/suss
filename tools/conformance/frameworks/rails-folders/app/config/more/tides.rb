Rails.application.routes.draw do
  get "/tides", to: "harbor#show"
end
