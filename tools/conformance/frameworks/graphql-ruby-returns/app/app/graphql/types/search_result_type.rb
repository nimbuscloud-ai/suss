module Types
  class SearchResultType < GraphQL::Schema::Union
    possible_types Types::OrderType, Types::RefundType

    def self.resolve_type(object, _context)
      case object
      when OrderRecord
        Types::OrderType
      when RefundRecord
        Types::RefundType
      when GhostRecord
        Types::GhostType
      else
        nil
      end
    end
  end
end
