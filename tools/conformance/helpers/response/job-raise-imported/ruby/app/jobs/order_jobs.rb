require "job_helper"

class ProcessOrdersJob < ActiveJob::Base
  def perform(fail_flag = false)
    JobHelper.raise_for("order") if fail_flag
  end
end

class ProcessUsersJob < ActiveJob::Base
  def perform(fail_flag = false)
    JobHelper.raise_for("user") if fail_flag
  end
end
