class SoldOutError < StandardError; end

module Types
  class BaseObject < GraphQL::Schema::Object; end

  class QueryType < Types::BaseObject
    field :ticket, String, null: false
    field :refund, String, null: false

    def ticket
      raise SoldOutError, "No seats"
    end

    def refund
      raise GraphQL::ExecutionError, "Too late"
    end
  end
end
