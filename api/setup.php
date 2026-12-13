<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require __DIR__ . '/common.php';

try {
    $config = dirname((string)realpath(WEB_ROOT)) . '/maja-config.php';
    if (!is_file($config)) throw new RuntimeException('Create the private maja-config.php file first.');
    $settings = require $config;
    $path = $settings['database'] ?? '';
    $directory = realpath(dirname($path));
    $root = realpath(WEB_ROOT);
    if (!$path || !$directory || !$root || $directory === $root ||
        str_starts_with($directory . DIRECTORY_SEPARATOR, $root . DIRECTORY_SEPARATOR)) {
        throw new RuntimeException('Choose a database path in an existing private directory outside the web root.');
    }
    if (file_exists($path)) throw new RuntimeException('Database already exists; setup will not overwrite it.');
    fwrite(STDOUT, "Administrator username: ");
    $username = trim((string)fgets(STDIN));
    fwrite(STDOUT, "Administrator password (input is visible): ");
    $password = rtrim((string)fgets(STDIN), "\r\n");
    if ($username === '' || strlen($username) > 100 || strlen($password) < 12 || strlen($password) > 1024) {
        throw new RuntimeException('Use a username and a password of 12 to 1024 bytes.');
    }
    $db = new PDO('sqlite:' . $path);
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $db->beginTransaction();
    $db->exec('CREATE TABLE admins (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL)');
    $db->exec('CREATE TABLE login_attempts (ip_hash TEXT NOT NULL, attempted_at INTEGER NOT NULL)');
    foreach (['breeding_animals', 'rabbits', 'kittens'] as $table) {
        $db->exec("CREATE TABLE $table (id INTEGER PRIMARY KEY, name TEXT NOT NULL, breed TEXT NOT NULL, sex TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', price TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)");
    }
    create_photo_tables($db);
    create_parent_tables($db);
    create_page_content_table($db);
    $db->prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)')->execute([$username, password_hash($password, PASSWORD_DEFAULT)]);
    $seed = $db->prepare('INSERT INTO breeding_animals (name, breed, sex, details, updated_at) VALUES (?, ?, ?, ?, ?)');
    foreach ([
        ['Maple', 'Dværgvædder', 'Hun', 'Satin'], ['Buster', 'Dværgvædder', 'Han', 'Satin'],
        ['Maisie', 'Dværgvædder', 'Hun', ''], ['Mavis', 'Dværgvædder', 'Hun', ''],
        ['Kaufka', 'Fransk vædder', 'Hun', ''], ['Issac', 'Fransk vædder', 'Han', ''],
        ['Akari', 'Maine Coon', 'Hun', ''], ['Tsuki', 'Maine Coon', 'Hun', ''], ['Shila', 'Maine Coon', 'Hun', '']
    ] as $animal) {
        $animal[] = gmdate('Y-m-d');
        $seed->execute($animal);
    }
    $db->commit();
    fwrite(STDOUT, "Database created successfully.\n");
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage() . "\n");
    exit(1);
}
