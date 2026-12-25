# Runs one job for each request. Reports the error, whether a callback
# stopped the job before it ran, and the other jobs that were queued.
require "active_job"
require "json"
require "webrick"

require_relative "app/jobs/rate_jobs"

ActiveJob::Base.logger = nil
ActiveJob::Base.queue_adapter = :test
QUEUED = ActiveJob::Base.queue_adapter.enqueued_jobs

STATE = { stopped: false }
ActiveSupport::Notifications.subscribe("perform.active_job") do |*, payload|
  STATE[:stopped] = payload[:aborted] == true
end

def raised_from(queued)
  ActiveJob::Base.execute(queued)
  nil
rescue StandardError => e
  e.class.name
end

def run(producer, args)
  Object.const_get(producer.delete_suffix("#perform")).perform_later(*args)
  error = raised_from(QUEUED.shift)
  sends = QUEUED.map do |queued|
    payload = queued["arguments"].each_index.map { |at| "$#{at}" }
    { messageBus: "activejob", producer: producer, channel: queued["job_class"], payload: payload }
  end
  QUEUED.clear
  { sql: [], sends: sends, error: error, skipped: STATE[:stopped] }
end

server = WEBrick::HTTPServer.new(
  Port: ENV.fetch("PORT").to_i, BindAddress: "127.0.0.1",
  AccessLog: [], Logger: WEBrick::Log.new(File::NULL)
)
%w[TERM INT].each { |signal| trap(signal) { server.shutdown } }

server.mount_proc("/__suss_tables") { |_req, res| res.body = JSON.generate(tables: {}) }
server.mount_proc("/__suss_trigger") do |req, res|
  body = JSON.parse(req.body)
  res.body = JSON.generate(run(body.fetch("producer"), body.fetch("args", [])))
end

server.start
