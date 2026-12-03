Rails.application.routes.draw do
  get "/once", to: "locals#once"
  get "/overwritten", to: "locals#overwritten"
  get "/branch", to: "locals#branch"
  get "/either", to: "locals#either"
  get "/nowhere", to: "locals#nowhere"
  get "/later", to: "locals#later"
  get "/pattern", to: "locals#pattern"
  get "/parameter", to: "locals#parameter"
  get "/counter", to: "locals#counter"
  get "/flag", to: "locals#flag"
  get "/list", to: "locals#list"
end
