# Errors an action raises, with no rescue_from in the controller.
class RaisedController < ApplicationController
  def routing
    raise ActionController::RoutingError, "no such order" if failing?

    render json: { ok: true }
  end

  def configured
    raise GoneError if failing?

    render json: { ok: true }
  end

  def plain
    raise "no database" if failing?

    render json: { ok: true }
  end

  def not_raised
    error = GoneError.new("gone")
    render json: { message: error.message }
  end

  def table
    failure = FAILURES[params[:kind]]
    raise failure, "failed" if failure

    render json: { ok: true }
  end

  def argument
    check(!failing?, GoneError.new)
    render json: { ok: true }
  end
end
