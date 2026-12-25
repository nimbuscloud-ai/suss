module RestRouteHelper
  def self.register_rest(*args)
    router, prefix = args
    router.get("#{prefix}/info", to: "loops#rest_info")
  end
end

Rails.application.routes.draw do
  # 1. loop-routes: method, path, guard and handler from a list inside a mounted scope.
  route_specs = [
    { method: :get, path: "/items", to: "guarded#list_items" },
    { method: :post, path: "/items", to: "guarded#create_item" }
  ]
  scope "/loop" do
    for spec in route_specs
      match spec[:path], to: spec[:to], via: spec[:method]
    end
  end

  # 2. loop-callback: Hash#each with destructured entry inside a mounted scope.
  callback_specs = {
    "/notes" => [:get, "guarded#list_notes"],
    "/notes-create" => [:post, "guarded#create_note"]
  }
  scope "/cb" do
    callback_specs.each do |route_path, (verb, target)|
      match route_path, to: target, via: verb
    end
  end

  # 3. loop-list-changed: array may be mutated before the loop.
  dynamic_routes = [["/changed/first", "loops#show_first"]]
  if ENV["EXTRA_ROUTE"] == "1"
    dynamic_routes << ["/changed/extra", "loops#show_extra"]
  end
  dynamic_routes.each do |route_path, target|
    get route_path, to: target
  end

  # 4. wrapped-handler: action wrapped by an around_action concern from another file.
  scope "/wrapped" do
    get "/item", to: "loops#wrapped_item"
  end

  # 5. method-by-name: HTTP verb called via public_send in an each loop.
  scope "/by-name" do
    %i[get post].each do |verb|
      public_send(verb, "/ping", to: "loops#ping")
    end
  end

  # 6. app-in-rest-parameter: route mapper and prefix passed through *args.
  RestRouteHelper.register_rest(self, "/rest")
end
