class OrderConflictError < StandardError; end
class UserMissingError < StandardError; end

module JobErrors
  def self.raise_for(kind)
    raise OrderConflictError if kind == "order"
    raise UserMissingError
  end
end

class ProcessOrdersJob < ActiveJob::Base
  def perform(fail_flag = false)
    JobErrors.raise_for("order") if fail_flag
  end
end

class ProcessUsersJob < ActiveJob::Base
  def perform(fail_flag = false)
    JobErrors.raise_for("user") if fail_flag
  end
end
