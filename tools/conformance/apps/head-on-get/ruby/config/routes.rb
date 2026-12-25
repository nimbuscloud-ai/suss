Rails.application.routes.draw do
  get "/head-check", to: "health#head_check"
end
