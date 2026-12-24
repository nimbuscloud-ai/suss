class Parcel < ApplicationRecord
  after_save :tell_saved
  after_commit :tell_committed

  private

  def tell_saved
    ParcelSavedJob.perform_later(id)
  end

  def tell_committed
    ParcelCommittedJob.perform_later(id)
  end
end
