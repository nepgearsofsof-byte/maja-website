<?php
declare(strict_types=1);
require __DIR__ . '/common.php';

try {
    $db = database();
    $method = $_SERVER['REQUEST_METHOD'];
    $action = $_GET['action'] ?? 'animals';
    start_session();

    if ($action === 'session' && $method === 'GET') {
        respond(200, ['authenticated' => !empty($_SESSION['admin_id']), 'csrf' => $_SESSION['csrf']]);
    }

    if ($action === 'login' && $method === 'POST') {
        require_csrf();
        $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
        $localDevelopment = PHP_SAPI === 'cli-server' && in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true);
        if (!$https && !$localDevelopment) {
            respond(403, ['error' => 'Login kræver HTTPS.']);
        }
        $input = json_input();
        $username = is_string($input['username'] ?? null) ? trim($input['username']) : '';
        $password = is_string($input['password'] ?? null) ? $input['password'] : '';
        if (strlen($username) > 100 || strlen($password) > 1024) respond(400, ['error' => 'Ugyldigt login.']);
        $key = hash('sha256', $_SERVER['REMOTE_ADDR'] ?? 'unknown');
        $db->exec('BEGIN IMMEDIATE');
        $db->prepare('DELETE FROM login_attempts WHERE attempted_at < ?')->execute([time() - 900]);
        $count = $db->prepare('SELECT COUNT(*) FROM login_attempts WHERE ip_hash = ?');
        $count->execute([$key]);
        if ((int)$count->fetchColumn() >= 10) {
            $db->exec('COMMIT');
            respond(429, ['error' => 'For mange loginforsøg. Prøv igen om 15 minutter.']);
        }
        $db->prepare('INSERT INTO login_attempts (ip_hash, attempted_at) VALUES (?, ?)')->execute([$key, time()]);
        $query = $db->prepare('SELECT id, password_hash FROM admins WHERE username = ?');
        $query->execute([$username]);
        $admin = $query->fetch(PDO::FETCH_ASSOC);
        $valid = password_verify($password, $admin['password_hash'] ?? '$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2uheWG/igi.');
        if ($admin && $valid) {
            $db->prepare('DELETE FROM login_attempts WHERE ip_hash = ?')->execute([$key]);
            $db->exec('COMMIT');
            session_regenerate_id(true);
            $_SESSION['admin_id'] = (int)$admin['id'];
            $_SESSION['last_activity'] = time();
            $_SESSION['csrf'] = bin2hex(random_bytes(32));
            respond(200, ['csrf' => $_SESSION['csrf']]);
        }
        $db->exec('COMMIT');
        respond(401, ['error' => 'Forkert brugernavn eller adgangskode.']);
    }

    if ($action === 'logout' && $method === 'POST') {
        require_csrf();
        $_SESSION = [];
        session_destroy();
        respond(200, ['ok' => true]);
    }

    if ($action === 'change-password' && $method === 'POST') {
        require_admin();
        require_csrf();
        $input = json_input();
        $current = $input['currentPassword'] ?? null;
        $new = $input['newPassword'] ?? null;
        if (!is_string($current) || strlen($current) > 1024 || !is_string($new) || strlen($new) < 12 || strlen($new) > 72) {
            respond(400, ['error' => 'Den nye adgangskode skal være mellem 12 og 72 bytes.']);
        }
        $key = hash('sha256', 'password-change:' . $_SESSION['admin_id'] . ':' . ($_SERVER['REMOTE_ADDR'] ?? 'unknown'));
        $db->exec('BEGIN IMMEDIATE');
        $db->prepare('DELETE FROM login_attempts WHERE attempted_at < ?')->execute([time() - 900]);
        $count = $db->prepare('SELECT COUNT(*) FROM login_attempts WHERE ip_hash = ?');
        $count->execute([$key]);
        if ((int)$count->fetchColumn() >= 10) {
            $db->exec('COMMIT');
            respond(429, ['error' => 'For mange forsøg. Prøv igen om 15 minutter.']);
        }
        $db->prepare('INSERT INTO login_attempts (ip_hash, attempted_at) VALUES (?, ?)')->execute([$key, time()]);
        $query = $db->prepare('SELECT password_hash FROM admins WHERE id = ?');
        $query->execute([$_SESSION['admin_id']]);
        $hash = $query->fetchColumn();
        if (!is_string($hash) || !password_verify($current, $hash)) {
            $db->exec('COMMIT');
            respond(401, ['error' => 'Den nuværende adgangskode er forkert.']);
        }
        $db->prepare('UPDATE admins SET password_hash = ? WHERE id = ?')->execute([password_hash($new, PASSWORD_DEFAULT), $_SESSION['admin_id']]);
        $db->prepare('DELETE FROM login_attempts WHERE ip_hash = ?')->execute([$key]);
        $db->exec('COMMIT');
        session_regenerate_id(true);
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
        respond(200, ['csrf' => $_SESSION['csrf']]);
    }

    if ($action === 'page-content') {
        $page = $_GET['page'] ?? '';
        if (!is_string($page) || !in_array($page, ['about', 'contact'], true)) {
            respond(400, ['error' => 'Ugyldig side.']);
        }
        if ($method === 'GET') {
            $query = $db->prepare('SELECT content FROM page_content WHERE page = ?');
            $query->execute([$page]);
            $content = $query->fetchColumn();
            if ($content === false) respond(200, ['text' => (object)[], 'links' => (object)[]]);
            $decoded = json_decode($content, true);
            if (!is_array($decoded) || !isset($decoded['text'], $decoded['links'])) {
                throw new RuntimeException('Invalid saved page content.');
            }
            respond(200, ['text' => (object)$decoded['text'], 'links' => (object)$decoded['links']]);
        }
        if ($method !== 'PUT') respond(405, ['error' => 'Metoden understøttes ikke.']);
        require_admin();
        require_csrf();
        $input = json_input();
        $text = $input['text'] ?? null;
        $links = $input['links'] ?? null;
        if (!is_array($text) || !is_array($links) || count($text) > 100 || count($links) > 4) {
            respond(400, ['error' => 'Ugyldig sidetekst.']);
        }
        foreach ($text as $key => $value) {
            $validKey = $page === 'about'
                ? is_string($key) && (bool)preg_match('/^about-(?:tagline|[0-9]{2})$/D', $key)
                : is_string($key) && in_array($key, [
                    'contact-tagline', 'contact-intro', 'contact-phone-label', 'contact-phone',
                    'contact-email-label', 'contact-email', 'contact-facebook-rabbits-label',
                    'contact-facebook-rabbits', 'contact-facebook-cats-label', 'contact-facebook-cats'
                ], true);
            if (!$validKey || !is_string($value) || strlen($value) > 4000 || trim($value) === '') {
                respond(400, ['error' => 'Kontrollér sidens tekstfelter.']);
            }
        }
        foreach ($links as $key => $value) {
            if ($page !== 'contact' || !is_string($value) || strlen($value) > 2000) {
                respond(400, ['error' => 'Ugyldigt kontaktlink.']);
            }
            $valid = match ($key) {
                'phone' => (bool)preg_match('/^tel:\+?[0-9 ()-]{1,40}$/D', $value),
                'email' => str_starts_with($value, 'mailto:') && (bool)filter_var(substr($value, 7), FILTER_VALIDATE_EMAIL),
                'facebook-rabbits', 'facebook-cats' => (bool)filter_var($value, FILTER_VALIDATE_URL) && parse_url($value, PHP_URL_SCHEME) === 'https',
                default => false
            };
            if (!$valid) respond(400, ['error' => 'Kontrollér kontaktlinkene. Brug tel:, mailto: eller https://.']);
        }
        $content = json_encode(['text' => (object)$text, 'links' => (object)$links], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
        $db->prepare('INSERT INTO page_content (page, content) VALUES (?, ?) ON CONFLICT(page) DO UPDATE SET content = excluded.content')
            ->execute([$page, $content]);
        respond(200, ['ok' => true]);
    }

    if ($action === 'upload' && $method === 'POST') {
        require_admin();
        require_csrf();
        $file = $_FILES['image'] ?? null;
        if (!$file || $file['error'] !== UPLOAD_ERR_OK || $file['size'] > 5 * 1024 * 1024 || !is_uploaded_file($file['tmp_name'])) {
            respond(400, ['error' => 'Vælg et billede på højst 5 MB.']);
        }
        if (!extension_loaded('gd')) throw new RuntimeException('The GD extension is required for uploads.');
        $info = getimagesize($file['tmp_name']);
        if (!$info || $info[0] < 1 || $info[1] < 1 || $info[0] * $info[1] > 20000000) {
            respond(400, ['error' => 'Ugyldigt billede eller billedet er for stort.']);
        }
        $image = match ($info[2]) {
            IMAGETYPE_JPEG => imagecreatefromjpeg($file['tmp_name']),
            IMAGETYPE_PNG => imagecreatefrompng($file['tmp_name']),
            IMAGETYPE_WEBP => imagecreatefromwebp($file['tmp_name']),
            default => false
        };
        if (!$image) respond(400, ['error' => 'Brug et JPEG-, PNG- eller WebP-billede.']);
        $directory = WEB_ROOT . '/images/uploads';
        if (!is_dir($directory) && !mkdir($directory, 0755, true) && !is_dir($directory)) {
            throw new RuntimeException('Unable to create upload directory.');
        }
        $name = bin2hex(random_bytes(16)) . '.png';
        imagesavealpha($image, true);
        if (!imagepng($image, $directory . '/' . $name)) throw new RuntimeException('Unable to save image.');
        imagedestroy($image);
        respond(201, ['path' => 'images/uploads/' . $name]);
    }

    if ($action !== 'animals') respond(404, ['error' => 'Ikke fundet.']);
    $table = table_name((string)($_GET['type'] ?? ''));
    $photoTable = $table . '_photos';
    if ($method === 'GET') {
        $id = null;
        if (isset($_GET['id'])) {
            $id = filter_var($_GET['id'], FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
            if (!$id) respond(400, ['error' => 'Ugyldigt id.']);
        }
        $query = $db->prepare("SELECT id, name, breed, sex, details, description, status, price, image, updated_at FROM $table" . ($id ? " WHERE id = ?" : "") . " ORDER BY id");
        $query->execute($id ? [$id] : []);
        $animals = $query->fetchAll(PDO::FETCH_ASSOC);
        if ($id && !$animals) respond(404, ['error' => 'Dyret blev ikke fundet.']);
        $photos = $db->prepare("SELECT animal_id, path FROM $photoTable" . ($id ? " WHERE animal_id = ?" : "") . " ORDER BY animal_id, position");
        $photos->execute($id ? [$id] : []);
        $photosByAnimal = [];
        foreach ($photos as $photo) $photosByAnimal[$photo['animal_id']][] = $photo['path'];
        foreach ($animals as &$animal) {
            $animal['photos'] = $photosByAnimal[$animal['id']] ?? [];
            if ($table !== 'breeding_animals') $animal['parents'] = ['mother' => null, 'father' => null];
        }
        unset($animal);
        if ($table !== 'breeding_animals') {
            $parents = $db->prepare("SELECT animal_id, role, breeding_id, name, image FROM {$table}_parents" . ($id ? " WHERE animal_id = ?" : ""));
            $parents->execute($id ? [$id] : []);
            $parentsByAnimal = [];
            foreach ($parents as $parent) {
                $parentsByAnimal[$parent['animal_id']][$parent['role']] = [
                    'breeding_id' => $parent['breeding_id'], 'name' => $parent['name'], 'image' => $parent['image']
                ];
            }
            foreach ($animals as &$animal) {
                $animal['parents'] = array_replace($animal['parents'], $parentsByAnimal[$animal['id']] ?? []);
            }
            unset($animal);
        }
        respond(200, ['animals' => $animals]);
    }
    require_admin();
    require_csrf();
    if (!in_array($method, ['POST', 'PUT', 'DELETE'], true)) respond(405, ['error' => 'Metoden understøttes ikke.']);
    $input = json_input();
    $id = filter_var($input['id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if ($method !== 'POST' && !$id) respond(400, ['error' => 'Ugyldigt id.']);
    if ($method === 'DELETE') {
        $db->exec('BEGIN IMMEDIATE');
        $removedPhotos = array_merge(animal_photo_paths($db, $table, $id), parent_photo_paths($db, $table, $id));
        $stmt = $db->prepare("DELETE FROM $table WHERE id = ?");
        $stmt->execute([$id]);
        if (!$stmt->rowCount()) {
            $db->exec('ROLLBACK');
            respond(404, ['error' => 'Dyret blev ikke fundet.']);
        }
        $db->exec('COMMIT');
        $result = ['ok' => true];
        if (!cleanup_photo_files($db, $removedPhotos)) $result['warning'] = 'Dyret er slettet, men nogle billedfiler kunne ikke fjernes. Kontakt administratoren.';
        respond(200, $result);
    }
    foreach (['name', 'breed', 'sex', 'details', 'status', 'price'] as $field) {
        if (!isset($input[$field]) || !is_string($input[$field]) || strlen($input[$field]) > 500) {
            respond(400, ['error' => 'Ugyldige oplysninger.']);
        }
        if (array_key_exists('description', $input)) {
            if (!is_string($input['description']) || strlen($input['description']) > 4000) {
                respond(400, ['error' => 'Ugyldig beskrivelse.']);
            }
            $input['description'] = trim($input['description']);
        }
        $input[$field] = trim($input[$field]);
    }
    $breeds = $table === 'kittens' ? ['Maine Coon'] : ($table === 'rabbits' ? ['Dværgvædder', 'Fransk vædder'] : ['Dværgvædder', 'Fransk vædder', 'Maine Coon']);
    $photos = $input['photos'] ?? null;
    if (!is_array($photos) || !array_is_list($photos) || count($photos) !== count(array_unique($photos, SORT_REGULAR))) {
        respond(400, ['error' => 'Ugyldige billeder.']);
    }
    foreach ($photos as $photo) {
        if (!is_string($photo) || (!is_protected_photo($photo) && !preg_match('~^images/uploads/[a-f0-9]{32}\.png$~D', $photo))) {
            respond(400, ['error' => 'Ugyldigt billede.']);
        }
    }
    if ($input['name'] === '' || !in_array($input['breed'], $breeds, true) ||
        !in_array($input['sex'], ['Hun', 'Han'], true) ||
        !in_array($input['status'], ['', 'Til salg', 'Reserveret', 'Solgt'], true) ||
        ($input['price'] !== '' && !preg_match('/^\d{1,8}$/D', $input['price']))) {
        respond(400, ['error' => 'Kontrollér dyrets oplysninger.']);
    }
    if (array_key_exists('parents', $input)) {
        if ($table === 'breeding_animals' || !is_array($input['parents']) ||
            array_diff(array_keys($input['parents']), ['mother', 'father']) ||
            !array_key_exists('mother', $input['parents']) || !array_key_exists('father', $input['parents'])) {
            respond(400, ['error' => 'Ugyldige forældreoplysninger.']);
        }
        foreach (['mother', 'father'] as $role) {
            $parent = $input['parents'][$role] ?? null;
            if ($parent === null) continue;
            if (!is_array($parent) || !array_key_exists('breeding_id', $parent) || !isset($parent['name'], $parent['image']) ||
                !is_string($parent['name']) || strlen($parent['name']) > 500 ||
                !is_string($parent['image']) ||
                ($parent['breeding_id'] !== null && $parent['breeding_id'] !== '' &&
                 ((!is_int($parent['breeding_id']) && !is_string($parent['breeding_id'])) ||
                  !filter_var($parent['breeding_id'], FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])))) {
                respond(400, ['error' => 'Ugyldige forældreoplysninger.']);
            }
            if ($parent['breeding_id'] === null) $parent['breeding_id'] = '';
            $input['parents'][$role] = $parent;
            if ($parent['breeding_id'] === '' && $parent['image'] !== '' &&
                !is_protected_photo($parent['image']) &&
                !preg_match('~^images/uploads/[a-f0-9]{32}\.png$~D', $parent['image'])) {
                respond(400, ['error' => 'Ugyldigt forældrebillede.']);
            }
        }
    }
    $values = [$input['name'], $input['breed'], $input['sex'], $input['details'], $input['status'], $input['price'], $photos[0] ?? '', gmdate('Y-m-d')];
    if ($method === 'POST') {
        $values[] = $input['description'] ?? '';
        $stmt = $db->prepare("INSERT INTO $table (name, breed, sex, details, status, price, image, updated_at, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    } else {
        $descriptionUpdate = array_key_exists('description', $input) ? ', description=?' : '';
        if ($descriptionUpdate !== '') $values[] = $input['description'];
        $stmt = $db->prepare("UPDATE $table SET name=?, breed=?, sex=?, details=?, status=?, price=?, image=?, updated_at=?$descriptionUpdate WHERE id=?");
        $values[] = $id;
    }
    $db->exec('BEGIN IMMEDIATE');
    $existingPhotos = $method === 'PUT' ? animal_photo_paths($db, $table, $id) : [];
    $existingParentPhotos = $method === 'PUT' ? parent_photo_paths($db, $table, $id) : [];
    $parentsToSave = [];
    if (array_key_exists('parents', $input)) {
        $breedingQuery = $db->prepare('SELECT id, name, breed, sex, image FROM breeding_animals WHERE id = ?');
        foreach (['mother', 'father'] as $role) {
            $parent = $input['parents'][$role] ?? null;
            if ($parent === null) continue;
            if ($parent['breeding_id'] !== '') {
                $breedingQuery->execute([$parent['breeding_id']]);
                $breeding = $breedingQuery->fetch(PDO::FETCH_ASSOC);
                $speciesMatches = $breeding && (($table === 'kittens') === ($breeding['breed'] === 'Maine Coon'));
                if (!$speciesMatches || $breeding['sex'] !== ($role === 'mother' ? 'Hun' : 'Han')) {
                    $db->exec('ROLLBACK');
                    respond(400, ['error' => 'Den valgte forælder er ugyldig.']);
                }
                $parentsToSave[$role] = [$breeding['id'], $breeding['name'], $breeding['image']];
            } else {
                if ($parent['image'] !== '' && (!is_file(WEB_ROOT . '/' . $parent['image']) ||
                    (is_protected_photo($parent['image']) && !in_array($parent['image'], $existingParentPhotos, true)))) {
                    $db->exec('ROLLBACK');
                    respond(400, ['error' => 'Forældrebilledet blev ikke fundet.']);
                }
                $parentsToSave[$role] = [null, trim($parent['name']), $parent['image']];
            }
        }
    }
    foreach ($photos as $photo) {
        $file = WEB_ROOT . '/' . $photo;
        clearstatcache(true, $file);
        if (!is_file($file) || (is_protected_photo($photo) && !in_array($photo, $existingPhotos, true))) {
            $db->exec('ROLLBACK');
            respond(400, ['error' => 'Ugyldigt billede.']);
        }
    }
    $removedPhotos = array_diff($existingPhotos, $photos);
    $stmt->execute($values);
    if ($method === 'PUT' && !$stmt->rowCount()) {
        $db->exec('ROLLBACK');
        respond(404, ['error' => 'Dyret blev ikke fundet.']);
    }
    if ($method === 'POST') $id = (int)$db->lastInsertId();
    $db->prepare("DELETE FROM $photoTable WHERE animal_id = ?")->execute([$id]);
    $insertPhoto = $db->prepare("INSERT INTO $photoTable (animal_id, position, path) VALUES (?, ?, ?)");
    foreach ($photos as $position => $photo) $insertPhoto->execute([$id, $position, $photo]);
    if (array_key_exists('parents', $input)) {
        $db->prepare("DELETE FROM {$table}_parents WHERE animal_id = ?")->execute([$id]);
        $insertParent = $db->prepare("INSERT INTO {$table}_parents (animal_id, role, breeding_id, name, image) VALUES (?, ?, ?, ?, ?)");
        foreach ($parentsToSave as $role => $parent) {
            $insertParent->execute([$id, $role, ...$parent]);
        }
        $removedPhotos = array_merge($removedPhotos, $existingParentPhotos);
    }
    if ($table === 'breeding_animals') {
        foreach (['rabbits', 'kittens'] as $offspring) {
            $db->prepare("UPDATE {$offspring}_parents SET name = ?, image = ? WHERE breeding_id = ?")
                ->execute([$input['name'], $photos[0] ?? '', $id]);
        }
    }
    $db->exec('COMMIT');
    $result = ['ok' => true];
    if (!cleanup_photo_files($db, $removedPhotos)) $result['warning'] = 'Dyret er gemt, men nogle billedfiler kunne ikke fjernes. Kontakt administratoren.';
    respond($method === 'POST' ? 201 : 200, $result);
} catch (Throwable $error) {
    error_log((string)$error);
    respond(500, ['error' => 'Der opstod en serverfejl. Prøv igen senere.']);
}
