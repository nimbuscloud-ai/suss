class GuardedCastController < ApplicationController
  before_action :require_auth

  def show
    render json: { form: "public_send" }, status: :ok
  end

  private

  def require_auth
    return if request.headers["X-Token"] == "ok"

    render json: { error: "unauthorized" }, status: :unauthorized
  end
end
