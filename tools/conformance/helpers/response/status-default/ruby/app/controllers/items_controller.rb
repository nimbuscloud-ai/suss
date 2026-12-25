class ItemsController < ApplicationController
  def orders
    reply
  end

  def users
    reply(409)
  end

  private

  def reply(status = 400)
    render json: { ok: false }, status: status
  end
end
