class OrdersController < ApplicationController
  def enqueue_pack
    PackJob.perform_async(params[:order_id])
    head :accepted
  end

  def enqueue_route
    queue = params[:urgent] ? "fast" : "slow"
    RouteJob.set(queue: queue).perform_async(params[:order_id])
    head :accepted
  end

  def enqueue_built
    payload = { "order_id" => params[:order_id] }
    payload["priority"] = "high" if params[:vip]
    RecordJob.perform_async(payload)
    head :accepted
  end
end
