class OrderConflictError < StandardError; end
class UserMissingError < StandardError; end

module JobHelper
  def self.raise_for(kind)
    raise OrderConflictError if kind == "order"
    raise UserMissingError
  end
end
