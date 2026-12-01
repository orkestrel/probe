# Refusal

Whether `isRefusedName` classifies a failed file creation as a host refusal of the caller-supplied name.

## Reading

- Blank condition cells match any value; every matching active row fires and must agree on each concluded outcome.
- `holds` rows govern current behavior and are proved against real subjects; `owed` rows name ruled gaps; `out` rows name retired rules.

## Axes

| column  | part      | from                                                           |
| ------- | --------- | -------------------------------------------------------------- |
| code    | condition | `readFaultCode(error)` fault code category                     |
| nul     | condition | `file.includes('\0')` presence of a NUL byte in the file path  |
| parent  | condition | `statSync(dirname(file))` status of the parent directory       |
| refused | outcome   | `isRefusedName(file, error)` (`yes` when true, `no` otherwise) |

## Rules

| id        | code                    | nul   | parent    | refused | why                                                                                 | state | today |
| --------- | ----------------------- | ----- | --------- | ------- | ----------------------------------------------------------------------------------- | ----- | ----- |
| refusal-1 | ENAMETOOLONG            |       |           | yes     | Classifies code ENAMETOOLONG as an unconditional name refusal.                      | holds |       |
| refusal-2 | `ERR_INVALID_ARG_VALUE` | true  |           | yes     | Classifies code `ERR_INVALID_ARG_VALUE` as a refusal only when nul is true.         | holds |       |
| refusal-3 | `ERR_INVALID_ARG_VALUE` | false |           | no      | Rejects code `ERR_INVALID_ARG_VALUE` when nul is false because flags also raise it. | holds |       |
| refusal-4 | ENOENT                  |       | directory | yes     | Classifies code ENOENT as a refusal when parent is an existing directory.           | holds |       |
| refusal-5 | ENOENT                  |       | absent    | no      | Rejects code ENOENT when parent is absent because missing parents are not names.    | holds |       |
| refusal-6 | other                   |       |           | no      | Rejects any other fault code such as permission or I/O failures.                    | holds |       |
