class ItemsController < ApplicationController
  def orders
    reply(409)
  end

  def users
    reply(422)
  end

  private

  def reply(status)
    render json: { ok: false }, status: status
  end
end
