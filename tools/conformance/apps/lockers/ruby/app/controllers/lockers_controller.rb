class LockersController < ApplicationController
  def uncaught
    Lockers.find(params[:id])
    head :ok
  end

  def caught
    Lockers.find(params[:id])
    head :ok
  rescue Lockers::Missing
    head :no_content
  end

  def partly
    Lockers.take(params[:id])
    head :ok
  rescue Lockers::Stuck
    head :accepted
  end

  def again
    Lockers.find(params[:id])
    head :ok
  rescue Lockers::Missing => e
    logger.warn(e.message)
    raise
  end

  def through
    Lockers.find_or_nil(params[:id])
    head :ok
  end
end
