require "pg"

module App
  def self.load_row(table)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end

  def self.load_item(is_archived)
    table = "orders"
    table = "archived_orders" if is_archived
    load_row(table)
  end
end
