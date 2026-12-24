require "pg"

module App
  def self.touch(mode, table)
    conn = PG.connect(ENV["DATABASE_URL"])
    if mode == "write"
      conn.exec_params("INSERT INTO #{table} (id) VALUES ($1)", ["1"])
      return
    end
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end

  def self.read_orders
    touch("read", "orders")
  end

  def self.write_orders
    touch("write", "orders")
  end
end
