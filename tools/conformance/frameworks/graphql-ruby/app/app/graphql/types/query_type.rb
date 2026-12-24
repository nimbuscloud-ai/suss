module Types
  class QueryType < Types::BaseObject
    field :exhibits, [Types::ExhibitType], null: false do
      argument :wing, String, required: false
    end
    field :exhibit, resolver: Resolvers::ExhibitResolver
    field :legacy_note, String, null: true, camelize: false do
      argument :exhibit_id, ID, required: true, camelize: false
    end
    field :desk_hours, String, null: false do
      argument :desk, String, required: true
    end

    def exhibits(wing: nil)
      Store.list_exhibits(wing)
    end

    def legacy_note(exhibit_id:)
      Store.read_note(exhibit_id)
    end

    def desk_hours(desk:)
      DeskSchedule.hours_for(desk)
    end
  end
end
