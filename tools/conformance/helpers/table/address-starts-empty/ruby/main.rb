require "pg"

module App
  def self.orders(ready)
    table = nil
    if ready
      table = "orders"
    end
    if table
      conn = PG.connect(ENV["DATABASE_URL"])
      conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
    end
  end
end
