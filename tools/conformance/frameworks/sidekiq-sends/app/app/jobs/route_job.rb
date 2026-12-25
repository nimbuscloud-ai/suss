class RouteJob
  include Sidekiq::Job

  def perform(order_id)
    { routed: order_id }
  end
end
