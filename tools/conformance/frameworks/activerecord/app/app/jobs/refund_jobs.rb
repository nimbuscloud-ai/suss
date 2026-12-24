# A callback stops the write of a refund above 100. create then returns
# a refund that isn't saved, and create! raises.
class CreateRefundJob < ActiveJob::Base
  def perform(amount)
    Refund.create(amount: amount)
  end
end

class CreateRefundOrRaiseJob < ActiveJob::Base
  def perform(amount)
    Refund.create!(amount: amount)
  end
end
