module Resolvers
  class SecretNoteResolver < GraphQL::Schema::Resolver
    type String, null: true

    def authorized?
      return false unless context[:user]

      true
    end

    def resolve
      "secret:#{context[:user]}"
    end
  end
end
