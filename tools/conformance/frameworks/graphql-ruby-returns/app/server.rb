require "json"
require "graphql"
require "webrick"

require_relative "app/models/store"
require_relative "app/graphql/types/base_object"
require_relative "app/graphql/types/order_type"
require_relative "app/graphql/types/refund_type"
require_relative "app/graphql/types/ghost_type"
require_relative "app/graphql/types/search_result_type"
require_relative "app/graphql/types/query_type"
require_relative "app/graphql/shop_schema"

DEFAULT_PARENT_FIELDS = ["Order.note"].freeze

def project_method?(type_defn, method_sym)
  type_defn.ancestors
    .take_while { |klass| klass != GraphQL::Schema::Object }
    .any? do |klass|
      klass.instance_methods(false).include?(method_sym) ||
        klass.private_instance_methods(false).include?(method_sym)
    end
end

def own_resolvers
  found = []
  ShopSchema.types.each do |type_name, type_defn|
    next if type_name.start_with?("__") || !type_defn.kind.object?

    type_defn.fields.each do |field_name, field_defn|
      key = "#{type_name}.#{field_name}"
      has_resolver = !field_defn.resolver.nil? || project_method?(type_defn, field_defn.resolver_method)
      found << key if has_resolver || DEFAULT_PARENT_FIELDS.include?(key)
    end
  end
  found.sort
end

server = WEBrick::HTTPServer.new(
  Port: ENV.fetch("PORT").to_i,
  BindAddress: "127.0.0.1",
  AccessLog: [],
  Logger: WEBrick::Log.new(File::NULL)
)

trap("TERM") { server.shutdown }
trap("INT") { server.shutdown }

server.mount_proc "/__suss_resolvers" do |_req, res|
  res["content-type"] = "application/json"
  res.body = JSON.generate({ resolvers: own_resolvers })
end

server.mount_proc "/graphql" do |req, res|
  payload = req.body.nil? || req.body.empty? ? {} : JSON.parse(req.body)
  begin
    result = ShopSchema.execute(
      payload["query"],
      variables: payload["variables"] || {}
    )
    res["content-type"] = "application/json"
    res.body = JSON.generate(result.to_h)
  rescue GraphQL::Error => e
    res["content-type"] = "application/json"
    res.body = JSON.generate(
      {
        "data" => { "search" => nil },
        "errors" => [{ "message" => e.class.name, "path" => ["search"] }]
      }
    )
  end
end

server.start
