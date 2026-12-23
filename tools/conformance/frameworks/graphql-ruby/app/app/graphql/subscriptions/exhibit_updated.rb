module Subscriptions
  class ExhibitUpdated < Subscriptions::BaseSubscription
    argument :wing, String, required: false
    type Types::ExhibitType, null: false

    def update(wing: nil)
      Store.list_exhibits(wing).first
    end
  end
end
