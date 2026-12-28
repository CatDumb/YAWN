# Hand test for the MVP

Automated tests cover the normal flows. This list holds what only a person can judge, or what no test
has touched. Work from top to bottom; the first section prepares data for the rest.

## 0. Start

1. Back up the current database if its data matters, because the new version changes the schema:
   `docker compose exec -T db pg_dump -U wio -Fc -f /tmp/yawn.dump wio`, then
   `docker compose cp db:/tmp/yawn.dump .\yawn-backup.dump`. Do not commit that file.
2. Run `powershell -ExecutionPolicy Bypass -File .\scripts\start-app.ps1`. It rebuilds the images,
   migrates the database and starts everything.
3. In Django Admin (`http://localhost:8000/admin/`) you need:
   - one HR/admin, one line manager and two employees, all with a base location
   - a fiscal period that covers today, and a policy rule for each project status
4. Open the app at `http://localhost:3000`. Without SMTP settings, sign-in codes are in
   `docker compose logs backend`.

## 1. HR sets up

- [ ] Administration in the menu opens Django Admin.
- [ ] Manager assignments: give both employees a manager. Then change one of them and read the hint about
      dates.
- [ ] Seat setup: create a floor, upload a real floor plan and place four seats, two by click and two by
      typed position.

## 2. Employee

- [ ] Sign in from a private window. Switch language and theme before signing in.
- [ ] Planner: plan days in all three modes. Delete two days quickly and undo the second.
- [ ] Seats: book, move and release a seat. Type a date with the keyboard.
- [ ] New record: choose In office, tag a colleague, add a photo by file and one by webcam. The camera
      light must go off after the photo, after closing, and after leaving the page.
- [ ] Block camera access in the browser. File upload must still work.
- [ ] Submit, then try to create a second record for the same date.
- [ ] Reports: compare a few days with your own calculation. Open the CSV in Excel.

## 3. Colleague and manager

- [ ] The tagged colleague sees only a name, a date and "In office". Endorse, withdraw, decline.
- [ ] The manager reads the note, opens the photos and the endorsements.
- [ ] Reject one claim with a preset reason. The employee gets an email and corrects the record.
- [ ] Approve several claims in one batch. Change one of them in another window first.
- [ ] My decisions shows what was decided, also after HR reverses an approval.

## 4. HR special cases

- [ ] Place a legal hold on a record with photos. The employee cannot delete them. Release it.
- [ ] Retire a booked seat and check the number shown.
- [ ] On a copy of the data: close a fiscal period with "Finalize selected period after its cutoff",
      reopen it, restore an expired claim, close it again. **Closing deletes the period's Planner data
      for good.**

## 5. Look and feel

- [ ] Read all Vietnamese text, including the three emails in a real mail client.
- [ ] Go through the main pages on a real phone. The camera needs HTTPS or localhost.
- [ ] Try dark theme, 200% zoom, and keyboard only.
- [ ] Log out and press Back. Nothing private may appear. Try Safari or Firefox too.

## Before production

- Set `WIO_PRIVATE_S3_BUCKET` and its credentials. Production does not start without it. Block public
  access, and keep versioning off or expire old versions; otherwise deleted photos remain.
- If the host does not run Compose, schedule these daily: `purge_expired_otps --hours 24`,
  `clearsessions`, `run_fiscal_jobs`, `purge_expired_evidence`, `purge_orphan_floor_plans`.
- Merging to `main` starts the staging workflow.
