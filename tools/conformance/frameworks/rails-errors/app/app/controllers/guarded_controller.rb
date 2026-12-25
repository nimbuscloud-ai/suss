# The filter raises, and the handler takes that error too.
class GuardedController < ApplicationController
  before_action :check_token

  rescue_from OrderError do |error|
    render json: { error: error.message }, status: error.status
  end

  def order
    render json: { ok: true }
  end

  private

  def check_token
    raise OrderError.new(401) unless request.headers["x-token"] == "ok"
  end
end
