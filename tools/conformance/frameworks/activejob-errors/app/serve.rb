# Queues one job for each request and runs it until ActiveJob is done with
# it. Reports how often it ran, the last error, whether that counts as a
# failure, and the other jobs that were queued.
require "active_job"
require "json"
require "webrick"

require_relative "app/jobs/rate_jobs"

ActiveJob::Base.logger = nil
ActiveJob::Base.queue_adapter = :test
QUEUED = ActiveJob::Base.queue_adapter.enqueued_jobs

STATE = { runs: 0, error: nil }
ActiveSupport::Notifications.subscribe("perform_start.active_job") do |*, _payload|
  STATE[:runs] += 1
  STATE[:error] = nil
end
%w[enqueue_retry discard retry_stopped].each do |event|
  ActiveSupport::Notifications.subscribe("#{event}.active_job") do |*, payload|
    STATE[:error] = payload[:error]
  end
end

def raised_from(queued)
  ActiveJob::Base.execute(queued)
  nil
rescue StandardError => e
  e
end

def run(producer, args)
  job = producer.delete_suffix("#perform")
  QUEUED.clear
  STATE.update(runs: 0, error: nil)
  Object.const_get(job).perform_later(*args)

  raised = nil
  while (index = QUEUED.index { |queued| queued["job_class"] == job })
    raised = raised_from(QUEUED.delete_at(index))
  end
  error = raised || STATE[:error]
  sends = QUEUED.map do |queued|
    payload = queued["arguments"].each_index.map { |at| "$#{at}" }
    { messageBus: "activejob", producer: producer, channel: queued["job_class"], payload: payload }
  end
  result = { sql: [], sends: sends, error: error&.class&.name }
  return result if error.nil?

  result.merge(failure: { runs: STATE[:runs], outcome: raised ? "fails" : "dropped" })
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
  res.body = JSON.generate(tables: {})
end

server.mount_proc "/__suss_trigger" do |req, res|
  body = JSON.parse(req.body)
  res["content-type"] = "application/json"
  res.body = JSON.generate(run(body.fetch("producer"), body.fetch("args", [])))
end

server.start
