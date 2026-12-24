require "pg"

module App
  def self.load_row(table)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end

  def self.skip(table)
    nil
  end

  ACTIONS = { "load" => method(:load_row), "skip" => method(:skip) }

  def self.orders
    load_row("orders")
  end

  def self.users(action)
    ACTIONS[action].call("users")
  end
end
