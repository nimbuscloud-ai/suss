# The model's default scope filters on deleted_at, and unscoped takes it off.
class ListMembersJob < ActiveJob::Base
  def perform
    Member.all.to_a
  end
end

class FindMembersJob < ActiveJob::Base
  def perform(name)
    Member.where(name: name).to_a
  end
end

class ListAllMembersJob < ActiveJob::Base
  def perform
    Member.unscoped.to_a
  end
end
