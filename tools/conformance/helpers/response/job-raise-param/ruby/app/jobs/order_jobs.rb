class OrderConflictError < StandardError; end
class UserMissingError < StandardError; end

module JobChecks
  def self.check(ok, failure)
    raise failure unless ok
  end
end

class ProcessOrdersJob < ActiveJob::Base
  def perform(fail_flag = false)
    JobChecks.check(!fail_flag, OrderConflictError)
  end
end

class ProcessUsersJob < ActiveJob::Base
  def perform(fail_flag = false)
    JobChecks.check(!fail_flag, UserMissingError)
  end
end
