module Slugged
  extend ActiveSupport::Concern

  included do
    before_save :set_slug
  end

  private

  def set_slug
    self.slug = title.parameterize
  end
end
