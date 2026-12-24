class MuseumSchema < GraphQL::Schema
  query Types::QueryType
  mutation Types::MutationType
  subscription Types::SubscriptionType

  def self.unauthorized_field(error)
    raise GraphQL::ExecutionError, "Unauthorized access to #{error.field.graphql_name}"
  end
end
