require "pg"

module App
  def self.load_row(options)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{options[:table]} WHERE id = $1", ["1"])
  end

  def self.orders
    load_row({ table: "orders" })
  end

  def self.users
    load_row({ table: "users" })
  end
end
