require "pg"

module App
  def self.load_row(table)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end

  def self.orders
    load_row("orders")
  end

  def self.users
    Thread.new("users", &method(:load_row)).value
  end
end
