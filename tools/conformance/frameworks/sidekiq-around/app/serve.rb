# Queues one job for each request and runs it in this process, with the
# app's middleware around it. Reports the error, whether the job ran at
# all, and the other jobs it queued.
require "json"
require "sidekiq"
# Sidekiq runs configure_server blocks only when its command line is loaded.
require "sidekiq/cli"
require "webrick"

REDIS_URL = ENV.fetch("REDIS_URL")
Sidekiq.default_job_options = { "retry" => false }
Sidekiq.default_configuration.redis = { url: REDIS_URL }

require_relative "config/sidekiq"
require_relative "app/jobs/rate_jobs"

DONE = Queue.new
STATE = { jid: nil, ran: false, sends: [] }

class RecordSend
  include Sidekiq::ClientMiddleware

  def call(_job_class, payload, _queue, _redis_pool)
    STATE[:sends] << payload if STATE[:jid]
    yield
  end
end

# Goes around the app's middleware.
class RecordEnd
  include Sidekiq::ServerMiddleware

  def call(_job, payload, _queue)
    yield
    DONE << nil if payload["jid"] == STATE[:jid]
  rescue StandardError => e
    DONE << e.class.name if payload["jid"] == STATE[:jid]
    raise
  end
end

# Goes inside the app's middleware, next to the job.
class RecordRun
  include Sidekiq::ServerMiddleware

  def call(_job, payload, _queue)
    STATE[:ran] = true if payload["jid"] == STATE[:jid]
    yield
  end
end

embedded = Sidekiq.configure_embed do |config|
  config.concurrency = 1
  config.logger.level = Logger::FATAL
  config.client_middleware { |chain| chain.add RecordSend }
  config.server_middleware do |chain|
    chain.prepend RecordEnd
    chain.add RecordRun
  end
end
embedded.run

def run(producer, args)
  job = Object.const_get(producer.delete_suffix("#perform"))
  jid = SecureRandom.hex(12)
  STATE.update(jid: jid, ran: false, sends: [])
  Sidekiq::Client.push("class" => job, "args" => args, "jid" => jid)
  error = DONE.pop(timeout: 10)
  sends = STATE[:sends].reject { |payload| payload["jid"] == jid }.map do |payload|
    { messageBus: "sidekiq", producer: producer, channel: payload["class"].to_s,
      payload: payload["args"].each_index.map { |i| "$#{i}" } }
  end
  { sql: [], sends: sends, error: error, skipped: error.nil? && !STATE[:ran] }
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

begin
  server.start
ensure
  embedded.stop
end
