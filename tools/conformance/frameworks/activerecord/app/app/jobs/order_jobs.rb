# A callback in a concern fills in the slug.
class CreateOrderJob < ActiveJob::Base
  def perform(title)
    Order.create(title: title)
  end
end

# update_all skips the callbacks, so the slug keeps its old value.
class RenameAllJob < ActiveJob::Base
  def perform(title)
    Order.where(status: "new").update_all(title: title)
  end
end
