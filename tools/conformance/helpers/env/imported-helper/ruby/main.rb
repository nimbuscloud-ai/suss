require_relative "helper"

module App
  def self.region
    Helper.setting("REGION")
  end

  def self.bucket
    Helper.setting("BUCKET")
  end
end
