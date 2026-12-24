require "pg"

module App
  def self.raw_load(table)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end

  def self.app_load(name)
    raw_load("app_#{name}")
  end

  def self.orders
    app_load("orders")
  end

  def self.users
    app_load("users")
  end
end
