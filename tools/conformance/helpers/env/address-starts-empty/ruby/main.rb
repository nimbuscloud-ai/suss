module App
  def self.region(ready)
    name = nil
    if ready
      name = "REGION"
    end
    ENV[name] if name
  end
end
