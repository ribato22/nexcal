# Upgrade and roll back a clinic

NexCal 2.7.0 includes PostgreSQL migrations for appointment constraints, payment receipts and integration delivery. The app runs pending migrations before it starts serving requests. Plan maintenance with the clinic and retain the previous deployment until staff have verified their records.

## Prepare the running installation

1. Record the running release, image ID or digest, Compose project name, environment file and proxy settings. A local source build may have only an image ID. Keep that image on the host and keep a protected copy of its source revision and configuration.
2. Before stopping the app, run `docker compose -f docker-compose.prod.yml exec app node -p "Intl.DateTimeFormat().resolvedOptions().timeZone"`. Preserve this value in `NEXCAL_TIMEZONE` during the upgrade. Existing stock deployments used UTC.
3. Rehearse a database restore into a separate Compose project. A v2.6 archive predates the receipt ledger, so compare booking counts and the amounts in the clinic’s own records. Keep the recovery app isolated from live patients, payment callbacks and outbound integrations. [Backup and restore guide](backup-and-restore.md)
4. Put the public URL into maintenance mode, stop the app using its existing Compose project and leave PostgreSQL running. Take a final database backup, record the time, and validate its checksum. Preserve the original database credentials and `AUTH_SECRET`.

## Upgrade to 2.8.0

From 2.7.0 the database schema is unchanged. Use the existing database, Compose project, time zone and environment file. If NEXCAL_IMAGE pins the old image, update that pin to the new tag or digest. After startup, compare the daily receipt count and gross total with the pre-upgrade report. A service price preview should match the amounts on the patient booking screen.

These Bash commands assume a clean Git checkout in the existing Compose project directory. Preserve any original `-p` and `--env-file` options in the function below. The release image targets Linux amd64 and the override uses Docker Compose 2.24.4 or later. The source build remains available for ARM64 and installations with local changes.

```bash
git fetch origin tag v2.8.0
git switch --detach v2.8.0
nexcal() { docker compose -f docker-compose.prod.yml -f docker-compose.image.yml "$@"; }
# Load the verified GitHub release archive from the installation guide, or fetch from GHCR:
# nexcal pull app
nexcal up -d --no-build --pull never --wait
nexcal ps
nexcal logs --tail 50 app
```

For a source installation, use `docker compose -f docker-compose.prod.yml up -d --build --wait` in the tagged checkout. The bundled database runs PostgreSQL 16. The migration role needs the `btree_gist` extension. Review conflicting active appointments if the migration reports an overlap for a practitioner.

The default GHCR image is `ghcr.io/ribato22/nexcal:2.8.0`. The tag CI job records its registry digest in the job summary. To pin the exact artifact, set `NEXCAL_IMAGE=ghcr.io/ribato22/nexcal@sha256:<published-digest>` in the deployment’s protected `.env`, replacing the placeholder with the digest hex value. [GitHub Container Registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)

Sign in and check the owner’s report, a staff member’s booking visibility, an existing appointment time and the public availability page. Review **Reservasi → Perlu rekonsiliasi** with the cashier. Pre-ledger paid bookings have no reliable payment date, so the migration leaves them for review. Existing connected Google calendars remain linked. Existing Google events created by an earlier release lack a stored event ID and need manual adjustment when their booking moves or is cancelled.

With the checks complete, reopen the proxy and inspect any Midtrans notifications that occurred during maintenance. Verify the receipt total for a known booking against the merchant and cashier records.

## Roll back

If the new app has never opened the database, return to the saved configuration, source revision or image and start it against the existing database. When rolling back from 2.8.0 to 2.7.0 on a database already migrated by 2.7.0, both versions use the same schema. Stop the app and restart its previous image on the same database to retain new receipts. For upgrades from earlier versions, assume migrations may have run even if the health check failed. Use the restore procedure below.

1. Keep the public URL in maintenance mode and stop the new app. Preserve its database volume and take a snapshot so records accepted since the upgrade can be reconciled.
2. Use the previous revision’s Compose files, original settings and saved image. Restore the final pre-upgrade archive to a **fresh PostgreSQL 16 volume** under a different Compose project name. Applying the older app image alone leaves the migrated schema in place. [Restore procedure](backup-and-restore.md#restore-into-a-fresh-volume)
3. Boot the previous app against the restored database on a private port. Compare booking counts, appointment times and financial records at the snapshot boundary. Reconcile later appointments, Midtrans transactions and cashier receipts before routing patients back. Retain the migrated volume until the clinic signs off.
