module RouteHelpers
  def self.setup_module(router)
    router.get("/module", to: "receivers#helper_module")
  end

  def self.setup_bound(router)
    router.get("/bound", to: "receivers#helper_bound")
  end
end
