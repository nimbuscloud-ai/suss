require "pg"

module App
  def self.orders(given = nil)
    table = "orders"
    if given
      table = given
    end
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end
end
