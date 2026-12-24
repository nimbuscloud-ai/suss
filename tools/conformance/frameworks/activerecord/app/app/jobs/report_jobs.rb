# Reports are paused. The callback runs where the job is sent, and nothing
# goes to the queue.
class ReportJob < ActiveJob::Base
  before_enqueue :stop_while_paused

  def perform(month)
  end

  private

  def stop_while_paused
    throw :abort
  end
end

class AskForReportJob < ActiveJob::Base
  def perform(month)
    ReportJob.perform_later(month)
  end
end
