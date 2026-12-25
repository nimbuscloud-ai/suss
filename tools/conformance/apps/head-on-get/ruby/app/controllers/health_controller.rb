class HealthController < ApplicationController
  def head_check
    render json: { ok: true }, status: :ok
  end
end
