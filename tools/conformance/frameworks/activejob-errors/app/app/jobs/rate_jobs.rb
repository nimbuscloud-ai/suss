class Busy < StandardError; end
class Broken < StandardError; end
class Gone < StandardError; end
class TooLate < StandardError; end
class Unavailable < StandardError; end
class Closed < Unavailable; end

# Busy is tried three times. Broken has no rule, so it fails the first time.
class FetchRatesJob < ActiveJob::Base
  retry_on Busy, attempts: 3, wait: 0

  def perform(bank)
    raise Busy if bank == "busy"
    raise Broken if bank == "broken"
  end
end

# Gone is forgotten, and the job doesn't count as failed.
class RemoveRatesJob < ActiveJob::Base
  discard_on Gone

  def perform(bank)
    raise Gone if bank == "gone"
  end
end

# The block runs after the third try, and the job doesn't count as failed.
class SendRatesJob < ActiveJob::Base
  retry_on Busy, attempts: 3, wait: 0 do |job, _error|
    RatesLateJob.perform_later(job.arguments.first)
  end

  def perform(bank)
    raise Busy if bank == "busy"
  end
end

class RatesLateJob < ActiveJob::Base
  def perform(bank)
  end
end

# It returns early, raises, or queues another job.
class RemindRatesJob < ActiveJob::Base
  def perform(bank, days)
    return if days.nil?
    raise TooLate if days > 5

    RatesLateJob.perform_later(bank)
  end
end

# Closed is an Unavailable too. The rule that is written last applies to it.
class CompareRatesJob < ActiveJob::Base
  retry_on Unavailable, attempts: 3, wait: 0
  discard_on Closed

  def perform(bank)
    raise Closed if bank == "closed"
    raise Unavailable if bank == "unavailable"
  end
end

# The same rules the other way round, so Closed is tried three times.
class CompareOldRatesJob < ActiveJob::Base
  discard_on Closed
  retry_on Unavailable, attempts: 3, wait: 0

  def perform(bank)
    raise Closed if bank == "closed"
    raise Unavailable if bank == "unavailable"
  end
end
