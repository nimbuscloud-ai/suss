module Types
  class ExhibitType < Types::BaseObject
    field :id, ID, null: false
    field :title, String, null: false
    field :wing, String, null: false
    field :closed, Boolean, null: false
    field :curator, Types::CuratorType, null: true
    field :gallery, String, null: false do
      argument :floor, Integer, required: false
    end
    field :pass_count, Integer, null: false, resolver_method: :count_passes

    def curator
      return nil if object[:curator_id].nil?

      Store.find_curator(object[:curator_id])
    end

    def gallery(floor: nil)
      raise GraphQL::ExecutionError, "Gallery closed for restoration" if object[:closed]

      "Floor #{floor || 1}: #{object[:wing]}"
    end

    def count_passes
      Store.pass_count(object[:id])
    end
  end
end
