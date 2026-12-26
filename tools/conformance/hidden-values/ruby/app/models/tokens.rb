module Tokens
  RETURNED_TOKEN = "EXAMPLE_MARKER_RETURNED"

  def self.current_token
    RETURNED_TOKEN
  end

  def self.api_key
    "EXAMPLE_MARKER_OWN_RETURN"
  end
end
