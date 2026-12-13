<?php
declare(strict_types=1);
ini_set('display_errors', '0');

const WEB_ROOT = __DIR__ . '/..';

function respond(int $status, array $data): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function database(): PDO {
    $config = dirname((string)realpath(WEB_ROOT)) . '/maja-config.php';
    if (!is_file($config)) {
        throw new RuntimeException('Missing private configuration file.');
    }
    $settings = require $config;
    if (!is_array($settings) || !isset($settings['database']) || !is_string($settings['database'])) {
        throw new RuntimeException('Invalid database configuration.');
    }
    $path = $settings['database'];
    $directory = realpath(dirname($path));
    $root = realpath(WEB_ROOT);
    if ($directory === false || $root === false || !is_file($path) ||
        $directory === $root || str_starts_with($directory . DIRECTORY_SEPARATOR, $root . DIRECTORY_SEPARATOR)) {
        throw new RuntimeException('Database must exist outside the public directory.');
    }
    $db = new PDO('sqlite:' . $path);
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $db->exec('PRAGMA busy_timeout = 5000');
    $db->exec('PRAGMA foreign_keys = ON');
    return $db;
}

function create_photo_tables(PDO $db): void {
    foreach (['breeding_animals', 'rabbits', 'kittens'] as $table) {
        $photos = $table . '_photos';
        $exists = $db->prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
        $exists->execute([$photos]);
        if ($exists->fetchColumn()) continue;
        $db->exec("CREATE TABLE $photos (
            animal_id INTEGER NOT NULL REFERENCES $table(id) ON DELETE CASCADE,
            position INTEGER NOT NULL,
            path TEXT NOT NULL,
            PRIMARY KEY (animal_id, position)
        )");
        $db->exec("INSERT INTO $photos (animal_id, position, path)
            SELECT id, 0, image FROM $table WHERE image <> ''");
    }
}

function create_parent_tables(PDO $db): void {
    foreach (['rabbits', 'kittens'] as $table) {
        $db->exec("CREATE TABLE IF NOT EXISTS {$table}_parents (
            animal_id INTEGER NOT NULL REFERENCES $table(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('mother', 'father')),
            breeding_id INTEGER REFERENCES breeding_animals(id) ON DELETE SET NULL,
            name TEXT NOT NULL DEFAULT '',
            image TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (animal_id, role)
        )");
    }
}

function create_page_content_table(PDO $db): void {
    $db->exec("CREATE TABLE IF NOT EXISTS page_content (
        page TEXT PRIMARY KEY,
        content TEXT NOT NULL
    )");
}

function parent_photo_paths(PDO $db, string $table, int $id): array {
    if ($table === 'breeding_animals') return [];
    $query = $db->prepare("SELECT image FROM {$table}_parents WHERE animal_id = ? AND image <> ''");
    $query->execute([$id]);
    return $query->fetchAll(PDO::FETCH_COLUMN);
}

function animal_photo_paths(PDO $db, string $table, int $id): array {
    $query = $db->prepare("SELECT path FROM {$table}_photos WHERE animal_id = ?
        UNION SELECT image FROM $table WHERE id = ? AND image <> ''");
    $query->execute([$id, $id]);
    return $query->fetchAll(PDO::FETCH_COLUMN);
}

function is_protected_photo(string $path): bool {
    return (bool)preg_match('~^images/[A-Za-z0-9 _.-]+\.(?:jpe?g|png|webp)$~iD', $path);
}

function cleanup_photo_files(PDO $db, array $paths): bool {
    if (!$paths) return true;
    $locked = false;
    $success = true;
    try {
        // Serialize the reference check and file deletion with animal writes.
        $db->exec('BEGIN IMMEDIATE');
        $locked = true;
        $references = $db->prepare('SELECT 1 FROM breeding_animals_photos WHERE path = ?
            UNION ALL SELECT 1 FROM rabbits_photos WHERE path = ?
            UNION ALL SELECT 1 FROM kittens_photos WHERE path = ?
            UNION ALL SELECT 1 FROM breeding_animals WHERE image = ?
            UNION ALL SELECT 1 FROM rabbits WHERE image = ?
            UNION ALL SELECT 1 FROM kittens WHERE image = ?
            UNION ALL SELECT 1 FROM rabbits_parents WHERE image = ?
            UNION ALL SELECT 1 FROM kittens_parents WHERE image = ? LIMIT 1');
        foreach (array_unique($paths) as $path) {
            if (is_string($path) && is_protected_photo($path)) continue;
            if (!is_string($path) || !preg_match('~^images/uploads/[a-f0-9]{32}\.png$~D', $path)) {
                error_log('Unable to remove an image with an invalid upload path.');
                $success = false;
                continue;
            }
            $references->execute(array_fill(0, 8, $path));
            $inUse = $references->fetchColumn() !== false;
            $references->closeCursor();
            if ($inUse) continue;
            $file = WEB_ROOT . '/' . $path;
            clearstatcache(true, $file);
            if ((file_exists($file) || is_link($file)) && !unlink($file)) {
                error_log('Unable to remove unused uploaded image: ' . $path);
                $success = false;
            }
        }
        $db->exec('COMMIT');
        $locked = false;
    } catch (PDOException $error) {
        error_log('Unable to remove unused uploaded images: ' . $error->getMessage());
        $success = false;
        if ($locked) {
            try {
                $db->exec('ROLLBACK');
            } catch (PDOException $rollbackError) {
                error_log('Unable to release image cleanup transaction: ' . $rollbackError->getMessage());
            }
        }
    }
    return $success;
}

function start_session(): void {
    if (session_status() === PHP_SESSION_ACTIVE) return;
    $secure = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    session_set_cookie_params(['httponly' => true, 'secure' => $secure, 'samesite' => 'Strict', 'path' => '/']);
    session_start();
    if (!empty($_SESSION['admin_id']) && (time() - ($_SESSION['last_activity'] ?? 0)) > 1800) {
        unset($_SESSION['admin_id']);
        session_regenerate_id(true);
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }
    if (!empty($_SESSION['admin_id'])) $_SESSION['last_activity'] = time();
    if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(32));
}

function require_csrf(): void {
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    if (!is_string($token) || !hash_equals($_SESSION['csrf'], $token)) {
        respond(403, ['error' => 'Ugyldig anmodning. Genindlæs siden.']);
    }
}

function require_admin(): void {
    if (empty($_SESSION['admin_id'])) respond(401, ['error' => 'Log ind først.']);
}

function json_input(): array {
    $body = file_get_contents('php://input', false, null, 0, 16385);
    if ($body === false || strlen($body) > 16384) respond(413, ['error' => 'Anmodningen er for stor.']);
    $input = json_decode($body, true);
    if (!is_array($input)) respond(400, ['error' => 'Ugyldige data.']);
    return $input;
}

function table_name(string $type): string {
    $tables = ['breeding' => 'breeding_animals', 'rabbits' => 'rabbits', 'kittens' => 'kittens'];
    if (!isset($tables[$type])) respond(400, ['error' => 'Ugyldig dyretype.']);
    return $tables[$type];
}
