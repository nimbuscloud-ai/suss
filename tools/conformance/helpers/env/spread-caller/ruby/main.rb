module App
  def self.setting(name)
    ENV[name]
  end

  def self.region
    setting("REGION")
  end

  def self.bucket
    args = ["BUCKET"]
    setting(*args)
  end
end
