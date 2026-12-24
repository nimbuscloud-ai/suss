require_relative "helper"

module App
  def self.orders
    Helper.load_row("orders")
  end

  def self.users
    Helper.load_row("users")
  end
end
