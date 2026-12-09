class ApplicationController < ActionController::API
  rescue_from Lockers::Missing, with: :not_found
  rescue_from Lockers::Stuck, with: :stuck

  private

  def not_found
    head :not_found
  end

  def stuck
    head :conflict
  end
end
