require "lockers"

class LockersController < ApplicationController
  def caught
    begin
      Lockers.find(params[:id])
    rescue Lockers::Missing
      return head :not_found
    end
    head :ok
  end

  def caught_all
    Lockers.find(params[:id])
    head :ok
  rescue Lockers::Stuck
    head :conflict
  end

  def implicit
    @found = Lockers.find(params[:id])
  rescue Lockers::Stuck
    head :conflict
  end

  def each_class
    Lockers.find(params[:id])
    head :ok
  rescue Lockers::Missing
    head :not_found
  rescue Lockers::Stuck
    head :conflict
  end

  def otherwise
    found = Lockers.find(params[:id])
  rescue Lockers::Missing
    head :not_found
  else
    return head :conflict if found.taken

    head :created
  end

  def another
    Lockers.find(params[:id])
    head :ok
  rescue Lockers::Missing
    raise Lost
  end

  def nested
    begin
      Lockers.find(params[:id])
    rescue Lockers::Missing
      return head :not_found
    end
    Lockers.open_locker(params[:id])
    head :ok
  rescue Lockers::Stuck
    head :conflict
  end

  def again
    begin
      Lockers.find(params[:id])
    rescue Lockers::Missing
      raise
    end
    head :ok
  rescue Lockers::Missing
    head :not_found
  end

  def cleanup
    Lockers.find(params[:id])
    head :ok
  rescue Lockers::Missing
    head :not_found
  ensure
    puts "closed"
  end

  def overridden
    Lockers.find(params[:id])
    status = :ok
  rescue Lockers::Missing
    status = :not_found
  ensure
    return head :accepted
  end

  def assigned
    found = begin
      Lockers.find(params[:id])
    rescue Lockers::Missing
      return head :not_found
    end
    puts found
    head :created
  end

  def inline
    Lockers.open_locker(params[:id]) rescue return head(:conflict)
    head :created
  end

  def loop
    Lockers.search(params[:id]).each do |one|
      Lockers.open_locker(one)
    rescue Lockers::Stuck
      return head :conflict
    end
    head :ok
  end

  def or_missing
    found = Lockers.search(params[:id]).first or return head :not_found
    puts found
    head :created
  end

  def and_missing
    Lockers.search(params[:id]).empty? and return head :not_found
    head :ok
  end

  def either
    Lockers.search(params[:id]).any? ? head(:ok) : head(:not_found)
  end

  def opened
    File.open("lockers.txt") do |lockers|
      return head :not_found unless lockers.read.include?(params[:id])

      return head :ok
    end
  end

  def locked
    LOCK.synchronize do
      return head :not_found if Lockers.search(params[:id]).empty?
    end
    head :ok
  end

  def searched
    free = Lockers.search(params[:id]).find { |one| !one.taken }
    return head :not_found if free.nil?

    head :ok
  end

  def grouped
    missing = false
    stuck = false
    begin
      Lockers.find(params[:id])
    rescue Lockers::Missing
      missing = true
    rescue Lockers::Stuck
      stuck = true
    end
    return head :not_found if missing
    return head :conflict if stuck

    head :ok
  end

  LOCK = Mutex.new
end
