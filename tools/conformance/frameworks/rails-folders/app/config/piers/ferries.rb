Rails.application.routes.draw do
  get "/ferries", to: "harbor#show"
end
