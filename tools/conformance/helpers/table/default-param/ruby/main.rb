require "pg"

module App
  def self.load_row(table = "orders")
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end

  def self.default_orders
    load_row
  end

  def self.users
    load_row("users")
  end
end
