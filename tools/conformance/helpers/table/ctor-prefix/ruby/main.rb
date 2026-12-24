require "pg"

class TableClient
  def initialize(prefix)
    @prefix = prefix
  end

  def load_row(name)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{@prefix}#{name} WHERE id = $1", ["1"])
  end
end

module App
  CLIENT = TableClient.new("app_")

  def self.orders
    CLIENT.load_row("orders")
  end

  def self.users
    CLIENT.load_row("users")
  end
end
