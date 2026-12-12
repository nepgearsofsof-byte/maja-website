<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require __DIR__ . '/common.php';

try {
    $db = database();
    $db->beginTransaction();
    foreach (['breeding_animals', 'rabbits', 'kittens'] as $table) {
        $columns = $db->query("PRAGMA table_info($table)")->fetchAll(PDO::FETCH_COLUMN, 1);
        if (!in_array('description', $columns, true)) {
            $db->exec("ALTER TABLE $table ADD COLUMN description TEXT NOT NULL DEFAULT ''");
        }
    }
    $db->commit();
    fwrite(STDOUT, "Description fields are ready.\n");
} catch (Throwable $error) {
    if (isset($db) && $db->inTransaction()) $db->rollBack();
    fwrite(STDERR, $error->getMessage() . "\n");
    exit(1);
}
