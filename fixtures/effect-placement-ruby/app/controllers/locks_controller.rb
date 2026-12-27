# Actions that test one name twice and write in between, or don't, and two
# that write in the arms of a case. The same routes are written in
# TypeScript and Python beside this fixture.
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

  def arms
    case params[:kind]
    when "shared"
      Lock.create!(owner: "everyone")
      head :created
    when "own"
      Lock.create!(owner: params[:owner])
      head :accepted
    else
      head :bad_request
    end
  end

  def rounds
    params[:rows].each do |row|
      case row[:kind]
      when "shared"
        Lock.create!(owner: "everyone")
      when "own"
        Lock.create!(owner: row[:owner])
        next
      end
    end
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
