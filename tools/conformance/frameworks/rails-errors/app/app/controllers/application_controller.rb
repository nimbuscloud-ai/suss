require_relative "../../lib/errors"

class ApplicationController < ActionController::Base
  rescue_from DeskError do
    render json: { error: "desk closed" }, status: 418
  end

  private

  def failing?
    params[:fail] == "1"
  end

  def check(ok, failure)
    raise failure unless ok
  end
end
