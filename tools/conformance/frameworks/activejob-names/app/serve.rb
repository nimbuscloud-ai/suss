require "active_job"
require "json"
require "webrick"

module ActionController
  class API
    attr_accessor :params

    def head(_status)
      nil
    end
  end
end

ActiveJob::Base.logger = nil
ActiveJob::Base.queue_adapter = :test

require_relative "config/initializers/active_job"
require_relative "app/jobs/ship_job"
require_relative "app/jobs/audit_job"
require_relative "app/jobs/billing_job"
require_relative "app/controllers/application_controller"
require_relative "app/controllers/orders_controller"

QUEUED = ActiveJob::Base.queue_adapter.enqueued_jobs
JOB_CLASSES = [ShipJob, AuditJob, BillingJob].freeze

def channel_for(queue, klass)
  q = queue.to_s
  return klass if q.empty? || q == "default"

  "#{q}##{klass}"
end

def slots_for(args)
  Array(args).each_index.map { |i| "$#{i}" }
end

def declared_workers
  JOB_CLASSES.map do |klass|
    queue = klass.new.queue_name
    arity = klass.instance_method(:perform).parameters.length
    {
      messageBus: "activejob",
      channel: channel_for(queue, klass.name),
      handler: "#{klass.name}#perform",
      receives: arity.times.map { |i| "$#{i}" }
    }
  end
end

ACTIONS = {
  "enqueueShip" => [:enqueue_ship, ->(args) { { order_id: args[0] } }],
  "enqueueAudit" => [:enqueue_audit, ->(args) { { order_id: args[0] } }],
  "enqueueBilling" => [:enqueue_billing, ->(args) { { order_id: args[0] } }]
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

  QUEUED.clear
  controller = OrdersController.new
  controller.params = to_params.call(body.fetch("args", []))
  controller.public_send(action)

  sends = []
  delivered = []
  QUEUED.each do |queued|
    channel = channel_for(queued["queue_name"], queued["job_class"])
    slots = slots_for(queued["arguments"])
    sends << {
      messageBus: "activejob",
      producer: producer,
      channel: channel,
      payload: slots
    }
    ActiveJob::Base.execute(queued)
    delivered << {
      messageBus: "activejob",
      channel: channel,
      handler: "#{queued["job_class"]}#perform",
      receives: slots
    }
  end
  QUEUED.clear

  res["content-type"] = "application/json"
  res.body = JSON.generate({ sends: sends, delivered: delivered })
end

server.start
