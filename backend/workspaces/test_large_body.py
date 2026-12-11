from .models import ApiRequest
from .test_api import ApiTestBase


class LargeRawBodyTests(ApiTestBase):
    def save(self, size):
        data = {"collection": self.collection.id, "name": "big", "method": "POST", "url": "https://x.test", "body_type": "raw", "body_raw": "x" * size}
        return self.post("/api/requests/", self.owner, data)

    def test_25_mb_raw_body_is_saved(self):
        r = self.save(25 * 1024 * 1024)
        self.assertEqual(r.status_code, 201)
        self.assertEqual(len(ApiRequest.objects.get(pk=r.data["id"]).body_raw), 25 * 1024 * 1024)

    def test_larger_raw_body_is_refused_with_a_reason(self):
        r = self.save(25 * 1024 * 1024 + 1)
        self.assertEqual(r.status_code, 400)
        self.assertIn("Binary", str(r.data["body_raw"]))
