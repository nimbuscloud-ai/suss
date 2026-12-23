module Resolvers
  class ExhibitResolver < Resolvers::BaseResolver
    type Types::ExhibitType, null: true
    argument :exhibit_id, ID, required: true

    def ready?(exhibit_id:)
      return false if exhibit_id == "draft"

      true
    end

    def resolve(exhibit_id:)
      raise GraphQL::ExecutionError, "Exhibit id is required" if exhibit_id.empty?

      Store.find_exhibit(exhibit_id)
    end
  end
end
