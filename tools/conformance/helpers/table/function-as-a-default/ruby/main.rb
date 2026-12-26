require "pg"

module App
  def self.plain(table)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM #{table} WHERE id = $1", ["1"])
  end

  def self.archived(table)
    conn = PG.connect(ENV["DATABASE_URL"])
    conn.exec_params("SELECT id FROM archive_#{table} WHERE id = $1", ["1"])
  end

  def self.with_default(table, fn = method(:plain))
    fn.call(table)
  end

  def self.orders
    with_default("orders")
  end

  def self.users
    with_default("users", method(:archived))
  end
end
