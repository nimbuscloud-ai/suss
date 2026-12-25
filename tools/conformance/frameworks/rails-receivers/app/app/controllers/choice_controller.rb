class ChoiceController < ApplicationController
  def item
    render json: { version: 1 }, status: :ok
  end

  if ENV["USE_V2"] == "1"
    def item
      if params[:alt] == "1"
        render json: { version: 2, created: true }, status: :created
        return
      end

      render json: { version: 2 }, status: :ok
    end
  end
end
