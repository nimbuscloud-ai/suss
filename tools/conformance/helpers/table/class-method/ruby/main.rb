require "pg"

class TableClient
  def load_row(table)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end
end

module App
  CLIENT = TableClient.new

  def self.orders
    CLIENT.load_row("orders")
  end

  def self.users
    CLIENT.load_row("users")
  end
end
