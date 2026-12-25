module JobResults
  def self.build_result(kind)
    { kind: kind, ok: true }
  end
end

class ProcessOrdersJob < ActiveJob::Base
  def perform
    JobResults.build_result("order")
  end
end

class ProcessUsersJob < ActiveJob::Base
  def perform
    JobResults.build_result("user")
  end
end
