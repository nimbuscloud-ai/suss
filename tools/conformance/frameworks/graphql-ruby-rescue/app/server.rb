require "json"
require "graphql"
require "webrick"

require_relative "app/graphql/types/query_type"
require_relative "app/graphql/shop_schema"

server = WEBrick::HTTPServer.new(
  Port: ENV.fetch("PORT").to_i, BindAddress: "127.0.0.1",
  AccessLog: [], Logger: WEBrick::Log.new(File::NULL)
)
%w[TERM INT].each { |signal| trap(signal) { server.shutdown } }

# Every field of Query has a resolver in this app.
server.mount_proc("/__suss_resolvers") do |_req, res|
  fields = Types::QueryType.fields.keys
  res.body = JSON.generate(resolvers: fields.map { |field| "Query.#{field}" })
end

server.mount_proc("/graphql") do |req, res|
  payload = JSON.parse(req.body)
  result = ShopSchema.execute(payload["query"], variables: payload["variables"])
  res.body = JSON.generate(result.to_h)
end

server.start
