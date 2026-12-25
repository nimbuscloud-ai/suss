module Types
  class QueryType < Types::BaseObject
    ORDERS = [{ id: "ord-1", label: "Tea Order" }].freeze
    ITEMS = [{ id: "itm-1", label: "Kettle" }].freeze
    MEMBERS = [{ id: "mem-1", label: "Ada" }].freeze

    include Types::CatalogFields
    include Types::BillingFields

    field :order, Types::RecordItemType, null: true, resolver_method: :find_order do
      argument :id, GraphQL::Types::ID, required: true
    end

    def find_order(id:)
      ORDERS.find { |row| row[:id] == id }
    end

    crud("item", ITEMS)
    crud("member", MEMBERS)
  end
end
