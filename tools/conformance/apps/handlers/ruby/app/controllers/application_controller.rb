class Lost < StandardError
end

class ApplicationController < ActionController::API
  rescue_from Lost, with: :on_lost

  private

  def on_lost
    head :gone
  end
end
