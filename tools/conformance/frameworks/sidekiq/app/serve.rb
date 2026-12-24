require "json"
require "sidekiq"
require "webrick"

module ActionController
  class API
    attr_accessor :params

    def head(_status)
      nil
    end
  end
end

require_relative "app/jobs/base_museum_job"
require_relative "app/jobs/pass_receipt_job"
require_relative "app/jobs/exhibit_audit_job"
require_relative "app/jobs/archive_exhibit_job"
require_relative "app/controllers/application_controller"
require_relative "app/controllers/passes_controller"

REDIS_URL = ENV.fetch("REDIS_URL")
LOCK = Mutex.new
CURRENT = { producer: "", sends: [], delivered: [] }

def channel_for(queue, klass)
  q = queue.to_s
  return klass if q.empty? || q == "default"

  "#{q}##{klass}"
end

def slots_for(args)
  Array(args).each_index.map { |i| "$#{i}" }
end

class RecordClientMiddleware
  attr_accessor :config

  def call(job_class, job, queue, _redis_pool)
    klass = job_class.is_a?(String) ? job_class : job_class.name
    LOCK.synchronize do
      CURRENT[:sends] << {
        messageBus: "sidekiq",
        producer: CURRENT[:producer],
        channel: channel_for(queue, klass),
        payload: slots_for(job["args"])
      }
    end
    yield
  end
end

class RecordServerMiddleware
  attr_accessor :config

  def call(_job_instance, job, queue)
    result = yield
    LOCK.synchronize do
      CURRENT[:delivered] << {
        messageBus: "sidekiq",
        channel: channel_for(queue, job["class"]),
        handler: "#{job["class"]}#perform",
        receives: slots_for(job["args"])
      }
    end
    result
  end
end

Sidekiq.configure_client do |config|
  config.redis = { url: REDIS_URL }
  config.client_middleware do |chain|
    chain.add RecordClientMiddleware
  end
end

embedded = Sidekiq.configure_embed do |config|
  config.redis = { url: REDIS_URL }
  config.queues = %w[mailers default archive]
  config.concurrency = 2
  config.logger.level = Logger::ERROR
  config.server_middleware do |chain|
    chain.add RecordServerMiddleware
  end
end
embedded.run

JOB_CLASSES = [PassReceiptJob, ExhibitAuditJob, ArchiveExhibitJob].freeze

def declared_workers
  JOB_CLASSES.map do |klass|
    queue = klass.get_sidekiq_options["queue"]
    arity = klass.instance_method(:perform).parameters.length
    {
      messageBus: "sidekiq",
      channel: channel_for(queue, klass.name),
      handler: "#{klass.name}#perform",
      receives: arity.times.map { |i| "$#{i}" }
    }
  end
end

ACTIONS = {
  "enqueueReceipt" => [:enqueue_receipt, ->(args) { { pass_id: args[0], visitor: args[1] } }],
  "enqueueUrgent" => [:enqueue_urgent, ->(args) { { pass_id: args[0], visitor: args[1] } }],
  "enqueueDelayed" => [:enqueue_delayed, ->(args) { { exhibit_id: args[0] } }],
  "enqueueBulk" => [:enqueue_bulk, ->(args) { { exhibit_id: args[0] } }],
  "enqueueArchive" => [:enqueue_archive, ->(args) { { exhibit_id: args[0] } }]
}.freeze

server = WEBrick::HTTPServer.new(
  Port: ENV.fetch("PORT").to_i,
  BindAddress: "127.0.0.1",
  AccessLog: [],
  Logger: WEBrick::Log.new(File::NULL)
)

trap("TERM") { server.shutdown }
trap("INT") { server.shutdown }

server.mount_proc "/__suss_workers" do |_req, res|
  res["content-type"] = "application/json"
  res.body = JSON.generate({ workers: declared_workers })
end

server.mount_proc "/__suss_trigger" do |req, res|
  body = JSON.parse(req.body)
  producer = body.fetch("producer")
  action, to_params = ACTIONS.fetch(producer)

  LOCK.synchronize do
    CURRENT[:producer] = producer
    CURRENT[:sends] = []
    CURRENT[:delivered] = []
  end

  controller = PassesController.new
  controller.params = to_params.call(body.fetch("args", []))
  controller.public_send(action)

  deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 0.5
  while Process.clock_gettime(Process::CLOCK_MONOTONIC) < deadline
    break unless LOCK.synchronize { CURRENT[:delivered].empty? }

    sleep 0.02
  end

  sends, delivered = LOCK.synchronize { [CURRENT[:sends].dup, CURRENT[:delivered].dup] }
  res["content-type"] = "application/json"
  res.body = JSON.generate({ sends: sends, delivered: delivered })
end

begin
  server.start
ensure
  embedded.stop
end
