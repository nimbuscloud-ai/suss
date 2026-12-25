class ItemsController < ApplicationController
  def orders
    check(params[:fail] != "1", NotFoundError)
    render json: { ok: true }
  end

  def users
    check(params[:fail] != "1", ConflictError)
    render json: { ok: true }
  end

  private

  def check(ok, failure)
    raise failure unless ok
  end
end
