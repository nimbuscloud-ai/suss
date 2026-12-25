module Extensions
  class SignedInExtension < GraphQL::Schema::FieldExtension
    def resolve(object:, arguments:, **_rest)
      raise GraphQL::ExecutionError, "Sign in required" unless object.context[:user]

      yield(object, arguments)
    end
  end
end
