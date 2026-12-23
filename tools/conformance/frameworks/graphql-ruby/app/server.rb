require "json"
require "graphql"
require "webrick"

require_relative "app/models/pass_rejected_error"
require_relative "app/models/desk_schedule"
require_relative "app/models/store"
require_relative "app/graphql/types/base_argument"
require_relative "app/graphql/types/base_field"
require_relative "app/graphql/types/base_input_object"
require_relative "app/graphql/types/base_object"
require_relative "app/graphql/types/curator_type"
require_relative "app/graphql/types/pass_type"
require_relative "app/graphql/types/exhibit_type"
require_relative "app/graphql/resolvers/base_resolver"
require_relative "app/graphql/resolvers/exhibit_resolver"
require_relative "app/graphql/mutations/base_mutation"
require_relative "app/graphql/mutations/reserve_pass"
require_relative "app/graphql/mutations/cancel_pass"
require_relative "app/graphql/subscriptions/base_subscription"
require_relative "app/graphql/subscriptions/exhibit_updated"
require_relative "app/graphql/types/query_type"
require_relative "app/graphql/types/mutation_type"
require_relative "app/graphql/types/subscription_type"
require_relative "app/graphql/museum_schema"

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
  MuseumSchema.types.each do |type_name, type_defn|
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
  result = MuseumSchema.execute(
    payload["query"],
    variables: payload["variables"] || {},
    context: { staff_token: req["x-staff-token"] }
  )
  res["content-type"] = "application/json"
  res.body = JSON.generate(result.to_h)
end

server.start
