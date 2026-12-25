require "active_record"
require "active_job"
require "json"
require "webrick"

ActiveJob::Base.logger = nil
ActiveJob::Base.queue_adapter = :test
ActiveRecord::Base.establish_connection(adapter: "sqlite3", database: "store.sqlite3")
ActiveRecord::Schema.verbose = false
require_relative "db/schema"

%w[app/models/application_record.rb app/models/shop.rb app/models/**/*.rb app/jobs/*.rb].each do |pattern|
  Dir[File.join(__dir__, pattern)].sort.each { |file| require file }
end

Order.create!(title: "First")
Shop::Ticket.create!(code: "T-1")
basket = Basket.create!(owner: "Ada")
OrderLine.create!(basket: basket, sku: "SKU-1")

SQL = []
ActiveSupport::Notifications.subscribe("sql.active_record") do |*, payload|
  SQL << payload[:sql] unless payload[:name] == "SCHEMA"
end

def error_from(job, args)
  job.perform_now(*args)
  nil
rescue StandardError => e
  e.class.name
end

def run(producer, args)
  SQL.clear
  error = error_from(Object.const_get(producer.delete_suffix("#perform")), args)
  { sql: SQL.dup, sends: [], error: error }
end

# Report SQL table names so renamed tables, prefixes, and class_name
# associations are checked against what ActiveRecord queries.
def tables
  ApplicationRecord.descendants.to_h do |model|
    [model.table_name, { name: model.table_name, columns: model.column_names }]
  end
end

server = WEBrick::HTTPServer.new(
  Port: ENV.fetch("PORT").to_i,
  BindAddress: "127.0.0.1",
  AccessLog: [],
  Logger: WEBrick::Log.new(File::NULL)
)
trap("TERM") { server.shutdown }
trap("INT") { server.shutdown }

server.mount_proc "/__suss_tables" do |_req, res|
  res["content-type"] = "application/json"
  res.body = JSON.generate(tables: tables)
end

server.mount_proc "/__suss_trigger" do |req, res|
  body = JSON.parse(req.body)
  res["content-type"] = "application/json"
  res.body = JSON.generate(run(body.fetch("producer"), body.fetch("args", [])))
end

server.start
