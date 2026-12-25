class PkgGuardController < ApplicationController
  GuardKit.protect(self)

  def protected
    render json: { ok: true }, status: :ok
  end
end
