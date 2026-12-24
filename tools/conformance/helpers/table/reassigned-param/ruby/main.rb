require "pg"

module App
  def self.load_row(table)
    table = "app_#{table}"
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end

  def self.orders
    load_row("orders")
  end

  def self.users
    load_row("users")
  end
end
