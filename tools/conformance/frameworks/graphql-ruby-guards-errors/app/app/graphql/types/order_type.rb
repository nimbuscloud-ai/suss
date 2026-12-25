module Types
  class OrderType < BaseObject
    field :id, ID, null: false
    field :total, Integer, null: false

    def total
      raise GraphQL::ExecutionError, "Total unavailable" if object[:id] == "broken"

      42
    end
  end
end
