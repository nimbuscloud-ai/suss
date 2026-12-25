class ItemsController < ApplicationController
  def orders
    reply({ status: 409 })
  end

  def users
    reply({ status: 422 })
  end

  private

  def reply(opts)
    render json: { ok: false }, status: opts[:status]
  end
end
