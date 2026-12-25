class ShopSchema < GraphQL::Schema
  query Types::QueryType

  # Without this, a SoldOutError would come out of ShopSchema.execute.
  rescue_from(SoldOutError) do
    raise GraphQL::ExecutionError, "Come back next week"
  end
end
