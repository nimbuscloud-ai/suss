class ShopSchema < GraphQL::Schema
  query Types::QueryType
  orphan_types Types::GhostType
end
