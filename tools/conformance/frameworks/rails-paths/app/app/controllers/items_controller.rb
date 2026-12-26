class ItemsController < ApplicationController
  def index
    render json: { items: [] }
  end
end
