class RouteLoader
end

RouteLoader.define_singleton_method(:load) do |router|
  router.get("/item", to: "receivers#class_member_item")
end
