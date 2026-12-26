# Actions that test one name twice and write in between, or don't. The
# second test decides whether the row is written. The same routes are
# written in TypeScript and Python beside this fixture.
class LocksController < ApplicationController
  def local
    owner = params[:owner]
    return head :conflict if owner

    owner = next_owner
    Lock.create!(owner: owner) if owner
    head :created
  end

  def captured
    owner = params[:owner]
    take = -> { owner = next_owner }
    return head :conflict if owner

    take.call
    Lock.create!(owner: owner) if owner
    head :created
  end

  def field
    return head :conflict if @owner

    refresh
    Lock.create!(owner: @owner) if @owner
    head :created
  end

  def kept
    owner = params[:owner]
    return head :conflict if owner

    refresh
    Lock.create!(owner: owner) if owner
    head :created
  end

  private

  def next_owner
    Net::HTTP.get(URI("https://owners.example.com/next"))
  end

  def refresh
    @owner = next_owner
  end
end
