# Dropped claims

These ten claims never count as passing, so the highest score is 96/106. Each of their checks fails
with "the bundle to install has no feed". The fixture half of each check stays in `ratchet.json`, so
the screens cannot break unnoticed.

The owner removed the Analytics tab in #106. The fixture halves of U13, U14 and U15 now check that a
feed which still sends sites shows none of them on Pulse.

The classes are `underspecified`, `missing-check` and `model-ceiling`.

| ID  | Claim                 | Class         | Failing check                | Why                                                      |
| --- | --------------------- | ------------- | ---------------------------- | -------------------------------------------------------- |
| S16 | Meetings              | missing-check | `spaces/meetings`            | no data source, dropped by the owner on 12 December 2026 |
| U3  | Phone                 | missing-check | `pulse/phone`                | no data source, dropped by the owner on 12 December 2026 |
| U8  | Requests vs cap       | missing-check | `pulse/requests-against-cap` | no data source, dropped by the owner on 12 December 2026 |
| U10 | Errors grouped by key | missing-check | `pulse/errors-by-key`        | no data source, dropped by the owner on 12 December 2026 |
| U11 | Gateway filter        | missing-check | `pulse/gateway-filter`       | no data source, dropped by the owner on 12 December 2026 |
| U12 | 8-char fingerprints   | missing-check | `pulse/short-fingerprints`   | no data source, dropped by the owner on 12 December 2026 |
| U13 | Site rows + sparkline | missing-check | `pulse/site-rows`            | no data source, dropped by the owner on 12 December 2026 |
| U14 | Analytics totals      | missing-check | `pulse/analytics-totals`     | no data source, dropped by the owner on 12 December 2026 |
| U15 | Quiet sites collapse  | missing-check | `pulse/quiet-sites`          | no data source, dropped by the owner on 12 December 2026 |
| U17 | Low-credit alerts     | missing-check | `pulse/low-credit`           | no data source, dropped by the owner on 12 December 2026 |
