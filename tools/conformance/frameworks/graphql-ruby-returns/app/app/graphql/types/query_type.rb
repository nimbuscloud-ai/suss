module Types
  class QueryType < BaseObject
    field :coupon, String, null: true do
      argument :code, String, required: true
    end

    field :order, Types::OrderType, null: true do
      argument :id, ID, required: true
    end

    field :search, Types::SearchResultType, null: true do
      argument :id, ID, required: true
    end

    def coupon(code:)
      return "10% off" if code == "SAVE10"

      nil
    end

    def order(id:)
      Store::ORDERS.fetch(id)
    end

    def search(id:)
      Store::SEARCH_RECORDS.fetch(id)
    end
  end
end
