Rails.application.routes.draw do
  get "/bound/secret", to: "bound#secret"
  get "/table-guard/data", to: "table_guard#data"
  get "/pkg-guard/protected", to: "pkg_guard#protected"
end
