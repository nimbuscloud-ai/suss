# Other projects install this gem and pass it responses of their own.
module Parcels
  def self.read_parcel(response)
    return nil if response.status == 451

    JSON.parse(response.body)
  end
end
