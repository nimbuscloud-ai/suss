require "pg"

module App
  def self.orders(given = [])
    table = "orders"
    given.each do |next_table|
      table = next_table
    end
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end
end
