class ItemsController < ApplicationController
  include Responder

  def orders
    reply(409)
  end

  def users
    reply(422)
  end
end
