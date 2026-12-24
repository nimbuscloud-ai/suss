module App
  def self.setting(service, key)
    ENV["#{service}_#{key}"]
  end

  def self.orders_host
    setting("ORDERS", "HOST")
  end

  def self.users_port
    setting("USERS", "PORT")
  end
end
