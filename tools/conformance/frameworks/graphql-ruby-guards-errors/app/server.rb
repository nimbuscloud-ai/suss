require "json"
require "graphql"
require "webrick"

require_relative "app/graphql/types/base_object"
require_relative "app/graphql/extensions/signed_in_extension"
require_relative "app/graphql/resolvers/secret_note_resolver"
require_relative "app/graphql/types/admin_report_type"
require_relative "app/graphql/types/order_type"
require_relative "app/graphql/types/query_type"
require_relative "app/graphql/shop_schema"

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
      has_resolver = !field_defn.resolver.nil? || project_method?(type_defn, field_defn.resolver_method)
      found << "#{type_name}.#{field_name}" if has_resolver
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
  result = ShopSchema.execute(
    payload["query"],
    variables: payload["variables"] || {},
    context: { user: req["x-user"] }
  )
  res["content-type"] = "application/json"
  res.body = JSON.generate(result.to_h)
end

server.start
