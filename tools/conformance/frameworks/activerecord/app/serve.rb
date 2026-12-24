# Runs one job for each request, and reports the SQL that ActiveRecord sent,
# the jobs that were queued, and the error the caller got.
require "active_record"
require "active_job"
require "json"
require "webrick"

ActiveJob::Base.logger = nil
ActiveJob::Base.queue_adapter = :test
ActiveRecord::Base.establish_connection(adapter: "sqlite3", database: "store.sqlite3")
ActiveRecord::Schema.verbose = false
require_relative "db/schema"

%w[app/models/application_record.rb app/models/concerns/*.rb app/jobs/*.rb app/models/*.rb].each do |pattern|
  Dir[File.join(__dir__, pattern)].sort.each { |file| require file }
end

Order.create(title: "First Order", status: "new")
Member.create(name: "Ada")
Invoice.create(status: "new")

SQL = []
QUEUED = ActiveJob::Base.queue_adapter.enqueued_jobs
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
  QUEUED.clear
  error = error_from(Object.const_get(producer.delete_suffix("#perform")), args)
  sends = QUEUED.map do |queued|
    payload = queued["arguments"].each_index.map { |index| "$#{index}" }
    { messageBus: "activejob", producer: producer, channel: queued["job_class"], payload: payload }
  end
  { sql: SQL.dup, sends: sends, error: error }
end

# The ActiveRecord pack calls a table by its model's name.
def tables
  ApplicationRecord.descendants.to_h do |model|
    [model.table_name, { name: model.name, columns: model.column_names }]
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
