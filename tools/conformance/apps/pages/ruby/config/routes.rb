Rails.application.routes.draw do
  get "/events", to: "pages#events"
  get "/messages", to: "pages#messages"
  get "/reports", to: "pages#report"
  get "/archives", to: "pages#archive"
  get "/accounts", to: "pages#account"
  get "/limits", to: "pages#limits"
end
