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
    create_parent_tables($db);
    $db->commit();
    fwrite(STDOUT, "Parent tables are ready.\n");
} catch (Throwable $error) {
    if (isset($db) && $db->inTransaction()) $db->rollBack();
    fwrite(STDERR, $error->getMessage() . "\n");
    exit(1);
}
