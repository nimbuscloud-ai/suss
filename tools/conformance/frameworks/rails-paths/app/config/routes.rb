require "path_defs"

Rails.application.routes.draw do
  def add_page(name, to:)
    get "/pages#{name}", to: to
  end

  get "/health", to: "paths#health"

  # helper-builds-path: two callers pass different suffixes.
  add_page "/home", to: "paths#page_home"
  add_page "/about", to: "paths#page_about"

  # path-from-missing-package: path constant from an external gem.
  post PathDefs::PATHS[:reports], to: "paths#package_reports"

  # prefix-from-environment: scope mounted at a prefix from an environment variable.
  settings = { base: ENV.fetch("MOUNT_BASE") }
  scope settings[:base] do
    get "/items", to: "paths#mounted_items"
  end

  # environment-in-call: route matched when AREA is "sales/eu".
  get "/api/sales/eu/orders", to: "paths#area_orders"

  # environment-by-key: route matched when REGION is "west".
  get "/by-key/west/stock", to: "paths#region_stock"

  # empty-controller-subclass: inherited action on a controller with an empty class body.
  get "/pens", to: "pens#index"
end
