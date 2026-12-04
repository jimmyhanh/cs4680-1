import unittest
from scripts.check_repository import violations


class RepositoryQualityTests(unittest.TestCase):
    def test_credentials_are_rejected(self):
        for name in ['.env', 'web/.env.production', 'server/private.pem', 'id_rsa']:
            with self.subTest(name=name):
                self.assertTrue(violations(name, 100))

    def test_documented_examples_are_allowed(self):
        self.assertEqual(violations('server/.env.example', 100), [])

    def test_media_is_rejected_case_insensitively(self):
        self.assertTrue(violations('exports/movie.MP4', 100))

    def test_large_files_are_rejected(self):
        self.assertTrue(violations('asset.bin', 10 * 1024 * 1024 + 1))

    def test_source_is_allowed(self):
        self.assertEqual(violations('src/app.ts', 2000), [])

    def test_runtime_databases_are_rejected(self):
        for name in ['data/studio.sqlite', 'data/studio.sqlite-wal', 'data/studio.sqlite-shm', 'backup.DB']:
            with self.subTest(name=name):
                self.assertTrue(violations(name, 100))
