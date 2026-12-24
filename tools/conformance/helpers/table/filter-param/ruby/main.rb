require "pg"

module App
  def self.find(table, filter)
    column, value = filter.first
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE #{column} = $1", [value])
  end

  def self.find_order
    find("orders", { order_id: "o-1" })
  end

  def self.find_user
    find("users", { email: "a@b.c" })
  end
end
