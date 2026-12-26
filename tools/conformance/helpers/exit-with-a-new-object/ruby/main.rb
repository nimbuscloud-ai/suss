require "optparse"

class Runner
  def run
    fail_mode = false
    OptionParser.new do |opts|
      opts.on("--fail") { fail_mode = true }
    end.parse!(ARGV)
    fail_mode ? 2 : 0
  end
end

exit(Runner.new.run)
