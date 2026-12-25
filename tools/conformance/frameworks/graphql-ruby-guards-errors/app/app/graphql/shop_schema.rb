class ShopSchema < GraphQL::Schema
  query Types::QueryType

  def self.unauthorized_field(error)
    raise GraphQL::ExecutionError, "Unauthorized access to #{error.field.graphql_name}"
  end

  def self.unauthorized_object(error)
    raise GraphQL::ExecutionError, "Unauthorized access to #{error.type.graphql_name}"
  end
end
