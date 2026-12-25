TABLE_JOBS = [
  ["PackJob", "pack"],
  ["InvoiceJob", "invoice"]
].freeze

TABLE_JOBS.each do |name, step|
  klass = Class.new do
    include Sidekiq::Job

    define_method(:perform) do |order_id|
      { step: step, order_id: order_id }
    end
  end
  Object.const_set(name, klass)
end
