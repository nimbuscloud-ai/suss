class ArchiveExhibitJob < BaseMuseumJob
  def perform(exhibit_id)
    { exhibit_id: exhibit_id }
  end
end
