require "optparse"

def main(argv)
  fail_mode = false
  OptionParser.new do |opts|
    opts.on("--fail") { fail_mode = true }
  end.parse!(argv)
  fail_mode ? 2 : 0
end

exit(main(ARGV))
