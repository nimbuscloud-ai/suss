class ShipJob
  include Sidekiq::Job

  def perform(order_id)
    { order_id: order_id }
  end
end
