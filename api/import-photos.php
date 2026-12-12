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
    $findAnimal = $db->prepare('SELECT id, image FROM breeding_animals WHERE name = ? AND breed = ?');
    $findPhotos = $db->prepare('SELECT path FROM breeding_animals_photos WHERE animal_id = ? ORDER BY position');
    $nextPosition = $db->prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM breeding_animals_photos WHERE animal_id = ?');
    $insert = $db->prepare('INSERT INTO breeding_animals_photos (animal_id, position, path) VALUES (?, ?, ?)');
    $setCover = $db->prepare("UPDATE breeding_animals SET image = ? WHERE id = ? AND image = ''");
    $animalsWithPhotos = [
        ['Akari', 'Maine Coon', 'Akari', 5],
        ['Shila', 'Maine Coon', 'Shila', 5],
        ['Tsuki', 'Maine Coon', 'Tsuki', 5],
        ['Maple', 'Dværgvædder', 'Maple', 5],
        ['Buster', 'Dværgvædder', 'Buster', 5],
        ['Maisie', 'Dværgvædder', 'Maisie', 5],
        ['Mavis', 'Dværgvædder', 'Mavis', 5],
        ['Kaufka', 'Fransk vædder', 'Kaufka', 4],
        ['Issac', 'Fransk vædder', 'Isaac', 5]
    ];
    foreach ($animalsWithPhotos as [$name, $breed, $fileName, $count]) {
        $findAnimal->execute([$name, $breed]);
        $animals = $findAnimal->fetchAll(PDO::FETCH_ASSOC);
        if (count($animals) !== 1) throw new RuntimeException("Expected exactly one $breed named $name.");
        $id = (int)$animals[0]['id'];
        $findPhotos->execute([$id]);
        $existing = $findPhotos->fetchAll(PDO::FETCH_COLUMN);
        if ($animals[0]['image'] !== ($existing[0] ?? '')) {
            throw new RuntimeException("The cover and photo list for $name are inconsistent.");
        }
        $nextPosition->execute([$id]);
        $position = (int)$nextPosition->fetchColumn();
        for ($number = 1; $number <= $count; $number++) {
            $suffix = $number === 1 ? '' : " $number";
            $photo = "images/$fileName$suffix.jpg";
            if (!is_file(WEB_ROOT . '/' . $photo) || !getimagesize(WEB_ROOT . '/' . $photo)) {
                throw new RuntimeException("Missing or invalid image: $photo");
            }
            if (!in_array($photo, $existing, true)) $insert->execute([$id, $position++, $photo]);
        }
        $setCover->execute([$existing[0] ?? "images/$fileName.jpg", $id]);
    }
    $db->commit();
    fwrite(STDOUT, "Animal photos linked successfully.\n");
} catch (Throwable $error) {
    if (isset($db) && $db->inTransaction()) $db->rollBack();
    fwrite(STDERR, $error->getMessage() . "\n");
    exit(1);
}
