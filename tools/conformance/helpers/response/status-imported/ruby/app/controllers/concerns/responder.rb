module Responder
  private

  def reply(status)
    render json: { ok: false }, status: status
  end
end
