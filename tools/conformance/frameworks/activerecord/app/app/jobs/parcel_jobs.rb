class LostParcel < StandardError; end

class ParcelSavedJob < ActiveJob::Base
  def perform(parcel_id)
  end
end

class ParcelCommittedJob < ActiveJob::Base
  def perform(parcel_id)
  end
end

class SendParcelJob < ActiveJob::Base
  def perform(address)
    Parcel.create(address: address)
  end
end

# The parcel is undone. ParcelSavedJob goes out for it anyway, and
# ParcelCommittedJob doesn't.
class SendParcelAndFailJob < ActiveJob::Base
  def perform(address)
    Parcel.transaction do
      Parcel.create(address: address)
      raise LostParcel
    end
  end
end
