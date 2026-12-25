class ConflictError < StandardError; end
class SoldOutError < ConflictError; end

class PriceError < StandardError; end
class OldPriceError < PriceError; end

class DeskError < StandardError; end
class LedgerError < StandardError; end
class RetryError < StandardError; end

# The status for this class is in config/application.rb.
class GoneError < StandardError; end

class OrderError < StandardError
  attr_accessor :status

  def initialize(status)
    super("order failed")
    @status = status
  end
end

class LockError < OrderError; end

class StorageError < StandardError
  attr_reader :busy

  def initialize(busy)
    super("no storage")
    @busy = busy
  end
end

FAILURES = {
  "gone" => GoneError,
  "missing" => ActionController::RoutingError
}.freeze
