class ItemsController < ApplicationController
  def orders
    code = params[:active] == "1" ? 200 : 409
    reply(code)
  end

  def users
    code = params[:active] == "1" ? 200 : 422
    reply(code)
  end

  private

  def reply(status)
    render json: { ok: status < 400 }, status: status
  end
end
