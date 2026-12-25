class ItemsController < ApplicationController
  def orders
    reply(409)
  end

  def dynamic
    reply(params[:code].to_i)
  end

  private

  def reply(status)
    render json: { ok: false }, status: status
  end
end
