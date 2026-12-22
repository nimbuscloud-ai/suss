# @suss/framework-sidekiq

Framework pack for [Sidekiq](https://github.com/sidekiq/sidekiq) background jobs in Ruby.

```sh
suss extract -f rails -f sidekiq
```

Job classes create worker summaries directly. Pass `-f rails` or `-f graphql-ruby` alongside `-f sidekiq` to record job enqueues from your routes and resolvers, and add `-f activerecord=suss.activerecord.json` to include the database queries a job runs.

```ruby
class OrderReceiptJob
  include Sidekiq::Job
  sidekiq_options queue: "mailers", retry: 3

  def perform(order_id)
    ReceiptSender.deliver(order_id)
  end
end

class OrdersController < ApplicationController
  def create
    OrderReceiptJob.perform_async(params[:id])
    head :accepted
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `include Sidekiq::Job` or `include Sidekiq::Worker` | a job consumer on `perform` (including when `Sidekiq::Job` or `perform` is inherited from a base class) |
| `sidekiq_options queue: "mailers"` | binds the job to `mailers#OrderReceiptJob` (`OrderReceiptJob` when `queue:` isn't set in the class body) |
| `OrderReceiptJob.perform_async(id)` | a send to `OrderReceiptJob` with the passed arguments, linking callers to `perform` in `suss check` and `suss ask` |
| `OrderReceiptJob.perform_in(5.minutes, id)`, `.perform_at(time, id)` | a send to `OrderReceiptJob`, skipping the leading delay or timestamp argument |
| `OrderReceiptJob.set(queue: "low").perform_async(id)` | a send to `OrderReceiptJob` when `.set(...)` is chained in front |
| `perform_async(...)` in a class method, or `self.class.perform_async(...)` in an instance method | a re-enqueue to the job class where that method is written |

## Options

This pack doesn't take any options. Any key in a config file stops the run with an unknown-option error.

## What it can't read

- When the job class comes from a variable or parameter (`worker_class.perform_async(id)`), even when a caller passes a class, suss records the send without a target job and doesn't pair it.
- `perform_bulk`, `perform_inline`, `Sidekiq::Client.push`, and `push_bulk` aren't read.
- When a subclass inherits `perform` from a base job and overrides a helper method that `perform` calls, the summary follows the base class's helper.
- `Sidekiq::IterableJob` workers (`build_enumerator` and `each_iteration`) aren't discovered, and external scheduler configs (`sidekiq-cron`, `sidekiq-scheduler`) aren't read. Unenqueued jobs aren't flagged as missing a producer.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-sidekiq.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
