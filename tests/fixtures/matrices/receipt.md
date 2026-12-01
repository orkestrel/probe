# Receipt

Whether `computeReceipt` mints a proof token for a claim verdict.

## Reading

- Blank condition cells match any value; every matching active row fires and must agree on each concluded outcome.
- `holds` rows govern current behavior and are proved against real subjects; `owed` rows name ruled gaps; `out` rows name retired rules.

## Axes

| column  | part      | from                                                                       |
| ------- | --------- | -------------------------------------------------------------------------- |
| ran     | condition | `PROBE_STAGES` completeness across `verdict.case` and `verdict.control`    |
| clean   | condition | `verdict.case` reporting zero issues across every stage                    |
| faulted | condition | Any `origin: 'instrument'` issue in `verdict.case` or `verdict.control`    |
| broke   | condition | Declared control stage reporting at least one `origin: 'claimant'` issue   |
| stayed  | condition | Non-declared control stages reporting zero `origin: 'claimant'` issues     |
| minted  | outcome   | `computeReceipt` returning a `receipt` token (`yes`) or `undefined` (`no`) |

## Rules

| id        | ran   | clean | faulted | broke | stayed | minted | why                                                                                                                      | state | today |
| --------- | ----- | ----- | ------- | ----- | ------ | ------ | ------------------------------------------------------------------------------------------------------------------------ | ----- | ----- |
| receipt-1 | true  | true  | false   | true  | true   | yes    | Mints a receipt when every stage ran, case stayed clean, faulted is false, control broke, and other stages stayed clean. | holds |       |
| receipt-2 | false |       |         |       |        | no     | Refuses a receipt when any stage in ran is missing or duplicated.                                                        | holds |       |
| receipt-3 |       | false |         |       |        | no     | Refuses a receipt when clean is false because the case reported an issue.                                                | holds |       |
| receipt-4 |       |       | true    |       |        | no     | Refuses a receipt when faulted is true because an instrument fault occurred.                                             | holds |       |
| receipt-5 |       |       |         | false |        | no     | Refuses a receipt when broke is false because the declared stage did not fail.                                           | holds |       |
| receipt-6 |       |       |         |       | false  | no     | Refuses a receipt when stayed is false because another control stage failed.                                             | holds |       |
