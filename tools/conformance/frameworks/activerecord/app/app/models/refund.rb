class Refund < ApplicationRecord
  before_create :check_amount

  private

  def check_amount
    throw :abort if amount > 100
  end
end
