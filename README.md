# Maja's Dyr

The animal pages load their data from an API. Administrators can log in at
`admin.html` to add, edit and delete breeding animals, rabbits and kittens,
and upload their pictures. The database has separate tables for each animal
group, ordered pictures for each group, and administrators. Select an animal
on an overview to see its details and all its pictures. There is no public
account registration.

The Type field holds short details such as Satin. All animals can also have a
separate description, shown between their first picture and any others. Rabbit
and kitten parents can be selected from breeding animals or entered as “Anden” with
an optional name and uploaded picture. Parent details remain available if a
breeding animal is deleted.

After logging in, an administrator can change their own password under
“Skift adgangskode” using their current password. New passwords must be
12–72 bytes. Accounts and passwords are stored separately in each installation's
private database; local test accounts do not create accounts on the live site.

Administrators can edit the text on “Om Maja” and “Kontakt” in the admin page.
The existing layout stays in place. The phone number is displayed as plain
text. When changing an email or Facebook contact, update both its visible
text and its link address (using `mailto:` or `https://`).
The original page text is used until changes are saved.

## Deploying to Vercel

Vercel uses the Node.js API in `api/site.js`, a hosted PostgreSQL database,
and a **public** Vercel Blob store for pictures. The existing PHP API and
local SQLite installation remain separate and continue to work as described
below. Changes made to one installation do not automatically appear in the
other. Node.js 22.13 or later is required locally for the migration; use a
current Node.js release.

To migrate an existing installation:

1. Stop editing the old site during migration. Back up its SQLite database
   using SQLite's backup facility and separately back up its entire `images`
   directory, including `images/uploads`. Keep both backups private. The
   database must have the photo, description, parent and page-content
   migrations below applied; run them on the old installation before taking
   the final backup. Never run the first-time setup on an existing database.
2. Create a **new, empty** hosted PostgreSQL database and a public Blob store.
   Connect both to the Vercel project's Production environment. Add the Blob
   read-write token to the connection. The project needs `DATABASE_URL` and
   `BLOB_READ_WRITE_TOKEN`; use a pooled PostgreSQL connection string with
   TLS. Do not commit credentials or paste them into chat.
3. On a trusted computer, install dependencies with `npm ci`. In PowerShell,
   set the two environment variables for this terminal, replacing neither with
   actual secrets in the commands or repository:

   ```powershell
   $env:DATABASE_URL = Read-Host "Production PostgreSQL connection string"
   $env:BLOB_READ_WRITE_TOKEN = Read-Host "Production Blob read-write token"
   npm run migrate:vercel -- "C:\private\backup.sqlite" "C:\private\old-site"
   ```

   Replace the two paths with the actual private backup and old-site
   directory. The old-site directory must contain the backed-up `images`
   directory. The migration copies accounts and password hashes, animals,
   ordered photos, parent snapshots and edited page content. Referenced
   photos are copied to Blob; original photos remain protected from
   automatic deletion. It creates the schema and refuses to overwrite an
   existing installation. It does not change the SQLite backup or old files.
   If a migration reports an uncertain commit, inspect the target database
   before retrying; retain the uploaded photos. Remove the environment
   variables from the terminal afterward.
4. Deploy this repository with Vercel's **Other** framework preset. The
   supplied build command and output directory publish only site assets, not
   the legacy PHP scripts or private backups. Redeploy after adding environment
   variables. Verify the animal pages, edited pages, admin login, password
   change, photo upload and deletion before directing visitors to the new site.
   Keep the old site and backups until the results have been verified.

Use separate PostgreSQL databases **and** Blob stores for Production and
Preview/Development: sharing either can let a preview modify or delete
production data. Import a separate copy for a preview when needed, and
protect previews containing private data. Database and Blob services may
incur charges; check their current limits and the eligibility of your Vercel
plan.

Uploads over 4 MiB are resized or compressed in the browser as needed to fit
Vercel's request limit; the original selection can be up to 5 MiB. The server
validates and re-encodes pictures as PNG before storing them. Unreferenced
uploads from interrupted edits are not removed automatically. A warning is
shown if automatic deletion fails; investigate the Blob store and database
before removing anything manually. Back up both PostgreSQL and Blob storage.

## PHP hosting requirements

- PHP 8.1 or later with PDO SQLite, SQLite3 and GD (JPEG, PNG and WebP support).
- HTTPS, a writable PHP session directory, and a writable `images/uploads`
  directory. PHP's upload and post limits must allow at least 5 MB.
- A private writable directory **outside every public web directory** for the
  SQLite database and its journal files, plus command-line PHP access for setup.
  SQLite requires a filesystem that supports its locking; ask the host if unsure.
- Point the website's document root at this project's root. If your shared host
  cannot provide these requirements, choose a host that can; static hosting
  alone cannot run the API.

## PHP first-time setup

1. Upload the site and create a private directory for the database. The parent
   of the project root must also be private. For example, with the site in
   `/home/account/public_html`, place the database in `/home/account/private`
   and the configuration in `/home/account/maja-config.php`.
2. Create that `maja-config.php` file **outside the document root**, alongside
   the project directory (not in `api`), with the actual absolute path:

   ```php
   <?php
   return ['database' => '/home/account/private/maja.sqlite'];
   ```

   Restrict the config and database directory to the hosting account and PHP
   process. Do not put database files, backups, or credentials in the public
   directory or commit them to version control.
3. Via SSH, run `php api/setup.php` from the project directory. Choose an
   administrator username and a unique password of at least 12 characters.
   The password is visible while typed; use a private terminal. Setup refuses
   to overwrite an existing database.
4. With the provided animal photos in `images`, run `php api/import-photos.php`
   to link them to the named breeding cats and rabbits. Running it again restores any
   original photo links removed since the previous import.
5. Visit `https://your-domain/admin.html` and log in. The existing named
   breeding animals are imported at setup. The previous rabbit and kitten
   cards were examples, not real listings, so those tables start empty.

For an existing installation, back up the database, deploy the updated files,
and run `php api/migrate-photos.php` once from the project directory. The
migration preserves existing pictures and can safely be run again. Do not run
setup again on an existing database. Run `php api/import-photos.php` to link
the provided photos to the named breeding animals; it preserves existing covers
and photo order. Administrators can add several pictures,
reorder them, and remove them in the animal editor; the first is the cover.

After backing up an existing database, run `php api/migrate-descriptions.php`
before using this version. This adds the description fields without changing
existing Type values, and can safely be run again.
Also run `php api/migrate-parents.php` after backing up an existing database to
add the parent tables. This migration can also be run again safely.
Run `php api/migrate-page-content.php` after backing up an existing database
to enable page editing. It is safe to run again.

The API accepts public reads only; changes and image uploads require a logged-in
administrator and a session-specific CSRF token. Login requires HTTPS except
for loopback connections to PHP's development server, and is rate-limited per client IP. Admin sessions expire
after 30 minutes of inactivity. Configure the web server to use HTTPS and
redirect HTTP to HTTPS. The host must expose HTTPS to PHP through `$_SERVER['HTTPS']`;
do not trust unconfigured reverse-proxy headers.

Admin uploads are validated and re-encoded as PNG. Saving after removing a picture,
or deleting an animal, deletes its uploaded files if no other animal uses them.
The original photos in the `images` directory are protected and are never
deleted automatically, even if they are removed from an animal.
If deletion fails, the administrator is warned and the error is logged; check
the upload directory and remove the affected files manually. Previously orphaned
files and files from interrupted uploads are not removed automatically.
Back up the private SQLite database
using SQLite's backup facility and also back up `images/uploads`. Keep backups
private, and test restoration.

## Local development

On this Windows computer, double-click `start-local.cmd` and open
`http://127.0.0.1:8000/`. Close the command window to stop the server.
The local test database and PHP runtime are stored in
`%LOCALAPPDATA%\MajaWebsiteTest`, outside the site. The initial test login is
in `%LOCALAPPDATA%\MajaWebsiteTest\test-login.txt`; keep that file private.
This account and database are for local testing only, not production.

For other environments:

Configure a private database as above, run setup, then start `php -S
127.0.0.1:8000` from the project directory and open
`http://127.0.0.1:8000/`. Opening the HTML files directly does not run PHP.
The built-in PHP server is for local development only.
