module Types
  class SubscriptionType < Types::BaseObject
    field :exhibit_updated, subscription: Subscriptions::ExhibitUpdated
  end
end
