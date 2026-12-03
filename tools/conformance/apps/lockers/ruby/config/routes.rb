Rails.application.routes.draw do
  get "/uncaught/:id", to: "lockers#uncaught"
  get "/caught/:id", to: "lockers#caught"
  get "/partly/:id", to: "lockers#partly"
  get "/again/:id", to: "lockers#again"
  get "/through/:id", to: "lockers#through"
end
