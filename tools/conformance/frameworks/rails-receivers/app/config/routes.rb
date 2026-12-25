require_relative "../lib/route_helpers"
require_relative "../lib/route_loader"
require_relative "../lib/route_table"
require_relative "../lib/route_table_fill"

class TableRunner
  def initialize
    @table = ROUTE_REGISTRY
  end

  def run(target)
    @table[:users].call(target)
  end
end

Rails.application.routes.draw do
  # 1. cast-receiver: public_send on a mounted guarded scope.
  scope "/cast" do
    public_send(:get, "/public-send", to: "guarded_cast#show")
  end

  # 2. helper-from-object: module method and extracted method object on a mounted scope.
  scope "/helper" do
    RouteHelpers.setup_module(self)
    setup_bound = RouteHelpers.method(:setup_bound)
    setup_bound.call(self)
  end

  # 3. member-added-to-class: singleton method added via define_singleton_method in another file.
  scope "/class-member" do
    RouteLoader.load(self)
  end

  # 4. function-put-in-table: hash filled in another file, read via alias and via an instance variable.
  handlers = ROUTE_REGISTRY
  handlers[:orders].call(self)
  TableRunner.new.run(self)

  # 5. export-one-of-two: controller action defined twice under an environment condition.
  get "/choice/item", to: "choice#item"
end
