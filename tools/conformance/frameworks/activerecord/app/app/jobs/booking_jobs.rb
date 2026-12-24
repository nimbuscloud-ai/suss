class FullyBooked < StandardError; end

# The error undoes the write and reaches the caller.
class BookAndFailJob < ActiveJob::Base
  def perform(place)
    Booking.transaction do
      Booking.create(place: place)
      raise FullyBooked
    end
  end
end

# ActiveRecord::Rollback undoes the write and stops at the transaction.
class BookAndRollBackJob < ActiveJob::Base
  def perform(place)
    Booking.transaction do
      Booking.create(place: place)
      raise ActiveRecord::Rollback
    end
  end
end

class BookJob < ActiveJob::Base
  def perform(place)
    Booking.transaction do
      Booking.create(place: place)
    end
  end
end
