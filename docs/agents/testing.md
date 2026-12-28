# Testing

Commands use Git Bash syntax. Results noted as "run" were checked on 2026-12-28.

## Backend

From `backend/`:

```sh
uv run pytest -p no:cacheprovider                      # full suite, needs 70% coverage
uv run pytest -p no:cacheprovider --no-cov tests/test_signup.py
uv run ruff check .
uv run ruff format --check .
uv run python manage.py makemigrations --check --dry-run --settings=config.settings.test
uv run python manage.py check --settings=config.settings.test
uv run python manage.py spectacular --validate --file schema.generated.yml --settings=config.settings.test
```

Delete `schema.generated.yml` afterwards. Use `--no-cov` for a partial run; otherwise it fails the 70%
limit even when all tests pass.

## Frontend

From `frontend/`:

```sh
npm test                                   # run: 18 files, 70 tests, about 4 seconds
npx vitest run src/lib/errors.test.ts      # one file
npm run i18n:check
npm run lint
npm run typecheck
npm run format:check
npm run test:coverage                      # 70% limits
npm run build
```

`scripts/check.ps1` runs most checks for both sides. It leaves out `i18n:check` and the end-to-end
tests, so run those separately.

## End to end

From `frontend/`: `npm run test:e2e`. First-time setup: `npx playwright install chromium`.

- It starts Django on port 8100 and Next.js on port 3100. Both ports must be free, and it will not
  reuse a running server. If Windows has reserved 8100, set `E2E_BACKEND_PORT` to another port.
- `tests/e2e/bootstrap.py` deletes and rebuilds `backend/.e2e`, then seeds one company, one employee,
  one manager and one manager assignment, plus one HR user, two employees and a base location for the
  seating journey, an employee without a manager for `manager-workflow.spec.ts`, three people used only
  by `endorsements.spec.ts` and three used only by `evidence.spec.ts`. It creates no fiscal period or
  policy rule.
- Specs sign in by reading the code from `backend/.e2e/mail`.
- It uses one worker, and specs share one database. Never run two at once in a checkout.
- `WIO_FIXED_NOW` is fixed at 2026-07-29 12:00 UTC, so server-side windows such as the 10-second undo
  never expire there.

## Backend fixtures

- `tests/conftest.py` has automatic fixtures. `isolate_private_storage` (new, uncommitted at the time of
  writing) sends private files to `tmp_path`. `freeze_business_date` fixes `timezone.now` at
  2026-07-23 17:30 UTC, which is 00:30 on Friday 2026-07-24 in the company time zone.
  `use_plain_staticfiles_storage` replaces the static files setup.
- Time does not move during a test. To test a deadline, change the stored timestamp, as in
  `test_approval_undo_is_server_timed_and_appends_reversal_history`, or override `WIO_FIXED_NOW`.
- There are no shared data fixtures or factories. Helpers are local to a file: `membership()` and
  `active_period()` in `test_phase3_contracts.py`, `employee_client` in `test_work_in_office.py`,
  `policy_employee` in `test_policy_foundation.py`.
- Log in with `client.force_login(user)`. Django's test client skips CSRF checks.
- `on_commit` callbacks do not run in a normal `db` test. Use
  `@pytest.mark.django_db(transaction=True)`, as in `test_auth.py`.
- Put tests for a new feature in a new file. This keeps parallel runs simple and avoids edit conflicts.

Cover at least: the happy path, each wrong role, another company, a stale version, a final period, the
audit event, and that private text is absent from errors and logs.

## Parallel runs

Each pytest process has its own in-memory SQLite database, so processes do not affect each other.
`pytest-xdist` is not installed. Give each process its own coverage file and turn the limit off, then
combine. From `backend/`:

```sh
out=$(mktemp -d)
run() { name=$1; shift; COVERAGE_FILE="$out/.coverage.$name" uv run pytest -q \
  -p no:cacheprovider --cov-fail-under=0 --cov-report= "$@" > "$out/$name.txt" 2>&1 \
  || { echo "$name FAILED"; cat "$out/$name.txt"; }; }
run contracts tests/test_phase3_contracts.py &
run records tests/test_work_in_office.py tests/test_policy_foundation.py &
run rest tests --ignore=tests/test_phase3_contracts.py \
  --ignore=tests/test_work_in_office.py --ignore=tests/test_policy_foundation.py &
wait
COVERAGE_FILE="$out/.coverage" uv run coverage combine "$out"
COVERAGE_FILE="$out/.coverage" uv run coverage report --fail-under=70
```

An equivalent split was run: 72, 77 and 78 tests passed in about 7 seconds, combined coverage 85%. New test
files fall into the `rest` group without changes.

Vitest already runs files in parallel. Backend, frontend unit and static checks can run at the same
time.

## PostgreSQL versus SQLite

Local tests use SQLite. CI sets `DJANGO_SETTINGS_MODULE=config.settings.development` and
`DATABASE_URL`, and the environment variable wins over `pyproject.toml`, so CI tests run on PostgreSQL.
The suite was run on PostgreSQL 17 too: 227 passed in about 22 seconds.

To repeat it, give the test settings a server where the user may create databases:

```sh
TEST_DATABASE_URL=postgresql://yawn_test:yawn_test@127.0.0.1:55432/my_branch \
  uv run pytest -p no:cacheprovider --no-cov
```

Django creates `test_my_branch` and drops it afterwards. Use a name of your own, because parallel runs
with one name collide. If `TEST_DATABASE_URL` or `DJANGO_SETTINGS_MODULE` is already set in your shell,
a "local" run is not using SQLite.

`tests/test_postgres_concurrency.py` runs real simultaneous transactions: two decisions on one claim,
two submissions for one date, and two companies advancing their periods. SQLite skips these tests. To
run only them, add the file name to the command above. Copy its `race` helper for new locking code.

| Topic | Difference |
| --- | --- |
| `select_for_update` | SQLite ignores it. Tests there cannot prove that a lock works. |
| Locking across a nullable relation | `select_for_update().select_related("employee__base_location")` fails on PostgreSQL with "FOR UPDATE cannot be applied to the nullable side of an outer join". Use `of=("self",)`. Both forms were run. |
| Advisory locks | `_lock_rate_limits` and `lock_single_active_company` do nothing on SQLite. |
| Errors inside a transaction | After an `IntegrityError`, PostgreSQL rejects further queries until rollback. Catch it outside `atomic()` or use a nested one. |
| `CharField` length | PostgreSQL enforces `max_length`; SQLite does not. |
| Parallel processes | Two runs on one PostgreSQL server use the same test database name and collide. Use separate database names. |

Run new locking code, constraints and migrations on PostgreSQL before calling them done.
