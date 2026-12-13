# Maja's Dyr

The animal pages load their data from a PHP API. Administrators can log in at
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
The existing layout stays in place. When changing a contact, update both its
visible text and its link address (using `tel:`, `mailto:` or `https://`).
The original page text is used until changes are saved.

## Hosting requirements

- PHP 8.1 or later with PDO SQLite, SQLite3 and GD (JPEG, PNG and WebP support).
- HTTPS, a writable PHP session directory, and a writable `images/uploads`
  directory. PHP's upload and post limits must allow at least 5 MB.
- A private writable directory **outside every public web directory** for the
  SQLite database and its journal files, plus command-line PHP access for setup.
  SQLite requires a filesystem that supports its locking; ask the host if unsure.
- Point the website's document root at this project's root. If your shared host
  cannot provide these requirements, choose a host that can; static hosting
  alone cannot run the API.

## First-time setup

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
