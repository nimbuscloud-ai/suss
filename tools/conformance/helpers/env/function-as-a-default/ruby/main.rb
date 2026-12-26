module App
  def self.plain(name)
    ENV[name]
  end

  def self.prefixed(name)
    ENV["APP_#{name}"]
  end

  def self.with_default(name, fn = method(:plain))
    fn.call(name)
  end

  def self.region
    with_default("REGION")
  end

  def self.bucket
    with_default("BUCKET", method(:prefixed))
  end
end
