# Lifecycle

State transitions of `LintStage` across warm onset, inspection, failure, and permanent teardown.

## Reading

- Blank condition cells match any value; every matching active row fires and must agree on each concluded outcome.
- `holds` rows govern current behavior and are proved against real subjects; `owed` rows name ruled gaps; `out` rows name retired rules.

## Axes

| column | part      | from                                                                                                                       |
| ------ | --------- | -------------------------------------------------------------------------------------------------------------------------- |
| from   | condition | Current lifecycle state of `LintStage`                                                                                     |
| event  | condition | Incoming lifecycle method call or warming completion event                                                                 |
| to     | outcome   | Resulting lifecycle state of `LintStage`                                                                                   |
| result | outcome   | Observable promise or refusal classification (`pending`, `joined`, `settled`, `ready`, `rejected`, `destroyed`, `ignored`) |

## Transitions

| id           | from      | event   | to        | result    | why                                                                                   | state | today |
| ------------ | --------- | ------- | --------- | --------- | ------------------------------------------------------------------------------------- | ----- | ----- |
| lifecycle-1  | idle      | start   | warming   | pending   | Transitions from idle on start to warming and launches the language server.           | holds |       |
| lifecycle-2  | idle      | inspect | warming   | pending   | Transitions from idle on inspect by starting warming before opening candidate drafts. | holds |       |
| lifecycle-3  | idle      | settle  | idle      | ignored   | Stays idle on settle when no warming promise is active.                               | holds |       |
| lifecycle-4  | idle      | fail    | idle      | ignored   | Stays idle on fail when no warming promise is active.                                 | holds |       |
| lifecycle-5  | idle      | destroy | destroyed | settled   | Transitions from idle on destroy to terminal destroyed immediately.                   | holds |       |
| lifecycle-6  | warming   | start   | warming   | joined    | Stays warming on start and returns the active warming promise.                        | holds |       |
| lifecycle-7  | warming   | inspect | warming   | joined    | Stays warming on inspect and awaits the active warming promise.                       | holds |       |
| lifecycle-8  | warming   | settle  | ready     | ready     | Transitions from warming on settle to ready once the handshake succeeds.              | holds |       |
| lifecycle-9  | warming   | fail    | failed    | rejected  | Transitions from warming on fail to failed and retains the warming refusal.           | holds |       |
| lifecycle-10 | warming   | destroy | destroyed | settled   | Transitions from warming on destroy to terminal destroyed and closes the transport.   | holds |       |
| lifecycle-11 | ready     | start   | ready     | settled   | Stays ready on start and resolves immediately through the settled warming promise.    | holds |       |
| lifecycle-12 | ready     | inspect | ready     | settled   | Stays ready on inspect and runs the candidate inspection against the warm server.     | holds |       |
| lifecycle-13 | ready     | settle  | ready     | ignored   | Stays ready on settle because warming already completed.                              | holds |       |
| lifecycle-14 | ready     | fail    | ready     | ignored   | Stays ready on fail because warming already succeeded.                                | holds |       |
| lifecycle-15 | ready     | destroy | destroyed | settled   | Transitions from ready on destroy to terminal destroyed and shuts down the server.    | holds |       |
| lifecycle-16 | failed    | start   | failed    | rejected  | Stays failed on start because LintStage retains its rejected warming promise.         | holds |       |
| lifecycle-17 | failed    | inspect | failed    | rejected  | Stays failed on inspect and rejects with the retained warming refusal.                | holds |       |
| lifecycle-18 | failed    | settle  | failed    | ignored   | Stays failed on settle because warming already settled as rejected.                   | holds |       |
| lifecycle-19 | failed    | fail    | failed    | ignored   | Stays failed on fail because warming already rejected.                                | holds |       |
| lifecycle-20 | failed    | destroy | destroyed | settled   | Transitions from failed on destroy to terminal destroyed and releases resources.      | holds |       |
| lifecycle-21 | destroyed | start   | destroyed | destroyed | Stays destroyed on start and rejects with a destroyed error.                          | holds |       |
| lifecycle-22 | destroyed | inspect | destroyed | destroyed | Stays destroyed on inspect and rejects with a destroyed error.                        | holds |       |
| lifecycle-23 | destroyed | settle  | destroyed | ignored   | Stays destroyed on settle because teardown is permanent.                              | holds |       |
| lifecycle-24 | destroyed | fail    | destroyed | ignored   | Stays destroyed on fail because teardown is permanent.                                | holds |       |
| lifecycle-25 | destroyed | destroy | destroyed | settled   | Stays destroyed on destroy and returns the existing closing promise.                  | holds |       |
