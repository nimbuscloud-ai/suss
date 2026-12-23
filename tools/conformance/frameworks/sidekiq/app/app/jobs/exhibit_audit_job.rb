class ExhibitAuditJob
  include Sidekiq::Job

  def perform(exhibit_id)
    { exhibit_id: exhibit_id }
  end
end
