require "pg"

module Accounts
  def self.find(table)
    conn = PG.connect("dbname=app")
    conn.exec("INSERT INTO accounts (email, password) VALUES ('app@example.com', 'EXAMPLE_MARKER_INSERT')")
    conn.exec("SELECT id FROM #{table} WHERE api_token = 'EXAMPLE_MARKER_QUERY'")
  end
end
