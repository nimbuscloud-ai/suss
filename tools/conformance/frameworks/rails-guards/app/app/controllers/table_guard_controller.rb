class TableGuardController < ApplicationController
  GUARDS = {
    "strict" => :require_token,
    "open" => :allow_all
  }

  before_action GUARDS[ENV["GUARD_MODE"]]

  def data
    render json: { ok: true }, status: :ok
  end

  private

  def require_token
    return if request.headers["X-Token"] == "ok"

    render json: { error: "unauthorized" }, status: :unauthorized
  end

  def allow_all
    nil
  end
end
