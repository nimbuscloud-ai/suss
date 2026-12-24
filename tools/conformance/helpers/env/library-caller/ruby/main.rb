module App
  def self.setting(name)
    ENV[name]
  end

  def self.region
    setting("REGION")
  end

  def self.bucket
    Thread.new("BUCKET", &method(:setting)).value
  end
end
