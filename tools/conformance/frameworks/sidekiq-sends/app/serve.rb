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

require_relative "app/jobs/notify_job"
require_relative "app/jobs/pack_job"
require_relative "app/jobs/route_job"
require_relative "app/jobs/record_job"
require_relative "app/controllers/application_controller"
require_relative "app/controllers/orders_controller"

REDIS_URL = ENV.fetch("REDIS_URL")
LOCK = Mutex.new
CURRENT = { producer: "", sends: [], delivered: [] }

def channel_for(queue, klass)
  q = queue.to_s
  return klass if q.empty? || q == "default"

  "#{q}##{klass}"
end

def send_payload_for(args)
  items = Array(args)
  if items.length == 1 && items[0].is_a?(Hash)
    return items[0].keys.map(&:to_s).sort
  end

  items.each_index.map { |i| "$#{i}" }
end

def worker_slots_for(klass)
  arity = klass.instance_method(:perform).parameters.length
  arity.times.map { |i| "$#{i}" }
end

class RecordClientMiddleware
  attr_accessor :config

  def call(job_class, job, queue, _redis_pool)
    klass = job_class.is_a?(String) ? job_class : job_class.name
    producer = Thread.current[:suss_producer] || CURRENT[:producer]
    LOCK.synchronize do
      CURRENT[:sends] << {
        messageBus: "sidekiq",
        producer: producer,
        channel: channel_for(queue, klass),
        payload: send_payload_for(job["args"])
      }
    end
    yield
  end
end

class RecordServerMiddleware
  attr_accessor :config

  def call(job_instance, job, queue)
    previous = Thread.current[:suss_producer]
    Thread.current[:suss_producer] = "perform"
    begin
      result = yield
    ensure
      Thread.current[:suss_producer] = previous
    end
    LOCK.synchronize do
      CURRENT[:delivered] << {
        messageBus: "sidekiq",
        channel: channel_for(queue, job["class"]),
        handler: "#{job["class"]}#perform",
        receives: worker_slots_for(job_instance.class)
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
  config.queues = %w[default]
  config.concurrency = 2
  config.logger.level = Logger::ERROR
  config.server_middleware do |chain|
    chain.add RecordServerMiddleware
  end
end
embedded.run

JOB_CLASSES = [NotifyJob, PackJob, RouteJob, RecordJob].freeze

def declared_workers
  JOB_CLASSES.map do |klass|
    queue = klass.get_sidekiq_options["queue"]
    {
      messageBus: "sidekiq",
      channel: channel_for(queue, klass.name),
      handler: "#{klass.name}#perform",
      receives: worker_slots_for(klass)
    }
  end
end

ACTIONS = {
  "enqueuePack" => [->(args) { run_controller(:enqueue_pack, { order_id: args[0] }) }, 2],
  "perform" => [->(args) { PackJob.new.perform(args[0]) }, 1],
  "enqueueRoute" => [->(args) { run_controller(:enqueue_route, { order_id: args[0], urgent: !args[1].to_s.empty? }) }, 0],
  "enqueueBuilt" => [->(args) { run_controller(:enqueue_built, { order_id: args[0], vip: !args[1].to_s.empty? }) }, 1]
}.freeze

def run_controller(action, params)
  controller = OrdersController.new
  controller.params = params
  controller.public_send(action)
end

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
  invoke, expected_delivered = ACTIONS.fetch(producer)

  LOCK.synchronize do
    CURRENT[:producer] = producer
    CURRENT[:sends] = []
    CURRENT[:delivered] = []
  end

  Thread.current[:suss_producer] = producer
  begin
    invoke.call(body.fetch("args", []))
  ensure
    Thread.current[:suss_producer] = nil
  end

  if expected_delivered > 0
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 2.0
    while Process.clock_gettime(Process::CLOCK_MONOTONIC) < deadline
      break if LOCK.synchronize { CURRENT[:delivered].length >= expected_delivered }

      sleep 0.02
    end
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
