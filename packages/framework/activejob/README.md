# @suss/framework-activejob

Framework pack for [ActiveJob](https://guides.rubyonrails.org/active_job_basics.html) jobs and [ActionMailer](https://guides.rubyonrails.org/action_mailer_basics.html) deliveries in Ruby.

```sh
suss extract -f rails -f activejob
```

Job and mailer classes create worker summaries directly. Pass `-f rails` or `-f graphql-ruby` alongside `-f activejob` to record enqueues from your routes and resolvers, and add `-f activerecord=suss.activerecord.json` to include the database queries a job runs.

```ruby
class ExportOrdersJob < ApplicationJob
  queue_as :exports

  def perform(account_id)
    OrderExporter.run(account_id)
  end
end

class ExportsController < ApplicationController
  def create
    ExportOrdersJob.perform_later(params[:account_id])
    OrderMailer.with(account_id: params[:account_id]).export_ready.deliver_later
    head :accepted
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `class ExportOrdersJob < ApplicationJob` (or `ActiveJob::Base`) | a job consumer on `perform` (including an inherited `perform` when the subclass body isn't empty) |
| `queue_as :exports` or `queue_as "exports"` | binds the job to `exports#ExportOrdersJob` (`ExportOrdersJob` when `queue_as` isn't set in the class body) |
| `ExportOrdersJob.perform_later(id)`, `.perform_now(id)` | a send to `ExportOrdersJob` with the passed arguments, linking callers to `perform` in `suss check` and `suss ask` |
| `ExportOrdersJob.set(wait: 5.minutes).perform_later(id)` | a send to `ExportOrdersJob` (including bare `perform_later` in a class method and `self.class.set(...).perform_later(...)` in an instance method) |
| `class OrderMailer < ApplicationMailer` (or `ActionMailer::Base`) | one consumer per public instance method, such as `OrderMailer.export_ready` |
| `OrderMailer.export_ready(id).deliver_later`, `.deliver_later!`, `OrderMailer.with(...).export_ready.deliver_later` | a send to `OrderMailer.export_ready` |

## Options

This pack doesn't take any options. Any key in a config file stops the run with an unknown-option error.

## What it can't read

- When the job class or mailer method is chosen at runtime (`job_class.perform_later(id)` or `public_send`), suss records the send without a target channel.
- `ActiveJob.perform_all_later` and `deliver_now` aren't read.
- A subclass with an empty body that inherits `perform` isn't discovered, and when a non-empty subclass overrides a helper method that inherited `perform` calls, the summary follows the base class's helper.
- A `queue_as` declared on a base class or written with a block (`queue_as { :exports }`) leaves the queue off the job's channel, pairing with enqueues on any queue. External scheduler files like Solid Queue's `recurring.yml` aren't read, and unenqueued jobs aren't flagged as missing a producer.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-activejob.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
