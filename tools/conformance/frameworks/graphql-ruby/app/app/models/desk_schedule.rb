class DeskSchedule
  def self.hours_for(desk)
    raise GraphQL::ExecutionError, "Desk is closed" if desk == "closed"

    "09:00 to 17:00"
  end
end
