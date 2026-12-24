require_relative "helper"

module App
  def self.orders
    Helper.publish("orders")
  end

  def self.users
    Helper.publish("users")
  end
end
