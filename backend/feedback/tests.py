import base64

from rest_framework.test import APITestCase

from .models import Feedback, FeedbackImage

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def headers(username, groups):
    return {"Remote-User": username, "Remote-Groups": groups, "Remote-Email": f"{username}@example.com"}


ADMIN = headers("asha", "fiberline-admins")
RAVI = headers("ravi", "fiberline-editors")
MEERA = headers("meera", "fiberline-viewers")


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


class FeedbackApiTests(APITestCase):
    def call(self, method, url, who, data=None):
        return getattr(self.client, method)(url, data, format="json", headers=who)

    def create(self, who=RAVI, **extra):
        body = {"kind": "bug", "title": "Send hangs", "body": "It never returns."}
        body.update(extra)
        res = self.call("post", "/api/feedback/", who, body)
        self.assertEqual(res.status_code, 201, res.content)
        return res.json()

    def test_user_sees_only_own_and_admin_sees_all(self):
        self.create(RAVI, title="Ravi's")
        self.create(MEERA, title="Meera's")
        mine = self.call("get", "/api/feedback/", RAVI).json()
        self.assertFalse(mine["is_admin"])
        self.assertEqual([r["title"] for r in mine["results"]], ["Ravi's"])
        everything = self.call("get", "/api/feedback/", ADMIN).json()
        self.assertTrue(everything["is_admin"])
        self.assertEqual({r["title"] for r in everything["results"]}, {"Ravi's", "Meera's"})
        self.assertEqual(self.call("get", "/api/feedback/", MEERA).json()["results"][0]["author"]["username"], "meera")

    def test_new_user_starts_with_empty_list(self):
        self.assertEqual(self.call("get", "/api/feedback/", RAVI).json()["results"], [])

    def test_other_users_ticket_is_hidden(self):
        fid = self.create(RAVI)["id"]
        for method, url, data in [
            ("get", f"/api/feedback/{fid}/", None),
            ("post", f"/api/feedback/{fid}/messages/", {"body": "hi"}),
            ("patch", f"/api/feedback/{fid}/", {"status": "closed"}),
        ]:
            self.assertEqual(self.call(method, url, MEERA, data).status_code, 404, url)

    def test_conversation_between_user_and_admin(self):
        fid = self.create(RAVI)["id"]
        ticket = self.call("post", f"/api/feedback/{fid}/messages/", ADMIN, {"body": "Looking into it."}).json()
        self.assertEqual([m["by_admin"] for m in ticket["messages"]], [False, True])
        again = self.call("post", f"/api/feedback/{fid}/messages/", RAVI, {"body": "Thanks!"}).json()
        self.assertEqual(len(again["messages"]), 3)
        row = self.call("get", "/api/feedback/", ADMIN).json()["results"][0]
        self.assertEqual((row["message_count"], row["last_by_admin"]), (3, False))

    def test_only_admin_changes_status_and_kind(self):
        fid = self.create(RAVI)["id"]
        self.assertEqual(self.call("patch", f"/api/feedback/{fid}/", RAVI, {"status": "closed"}).status_code, 403)
        res = self.call("patch", f"/api/feedback/{fid}/", ADMIN, {"status": "closed", "kind": "enhancement"})
        self.assertEqual((res.status_code, res.json()["status"], res.json()["kind"]), (200, "closed", "enhancement"))
        self.assertEqual(self.call("patch", f"/api/feedback/{fid}/", ADMIN, {"status": "nope"}).status_code, 400)

    def test_author_reply_reopens_closed_ticket_but_admin_reply_does_not(self):
        fid = self.create(RAVI)["id"]
        self.call("patch", f"/api/feedback/{fid}/", ADMIN, {"status": "closed"})
        self.assertEqual(self.call("post", f"/api/feedback/{fid}/messages/", ADMIN, {"body": "fyi"}).json()["status"], "closed")
        self.assertEqual(self.call("post", f"/api/feedback/{fid}/messages/", RAVI, {"body": "still broken"}).json()["status"], "open")

    def test_validation(self):
        bad = [
            {"kind": "priority", "title": "x", "body": "y"},
            {"kind": "bug", "title": "", "body": "y"},
            {"kind": "bug", "title": "x", "body": ""},
            {"kind": "bug", "title": "x" * 121, "body": "y"},
            {"kind": "bug", "title": "x", "body": "y" * 5001},
        ]
        for body in bad:
            self.assertEqual(self.call("post", "/api/feedback/", RAVI, body).status_code, 400, body)
        fid = self.create(RAVI)["id"]
        self.assertEqual(self.call("post", f"/api/feedback/{fid}/messages/", RAVI, {"body": "  "}).status_code, 400)

    def test_image_upload_and_download(self):
        ticket = self.create(RAVI, images=[{"name": "shot.png", "data": b64(PNG)}])
        image = ticket["messages"][0]["images"][0]
        self.assertEqual((image["name"], image["content_type"], image["size"]), ("shot.png", "image/png", len(PNG)))
        self.assertNotIn("data", image)
        got = self.call("get", f"/api/feedback/images/{image['id']}/", ADMIN).json()
        self.assertEqual(base64.b64decode(got["data"]), PNG)
        self.assertEqual(self.call("get", f"/api/feedback/images/{image['id']}/", RAVI).status_code, 200)
        self.assertEqual(self.call("get", f"/api/feedback/images/{image['id']}/", MEERA).status_code, 404)

    def test_image_only_reply_is_allowed(self):
        fid = self.create(RAVI)["id"]
        res = self.call("post", f"/api/feedback/{fid}/messages/", RAVI, {"images": [{"data": b64(PNG)}]})
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.json()["messages"][1]["images"][0]["name"], "screenshot")

    def test_image_rules(self):
        for image in [
            {"name": "a.svg", "data": b64(b"<svg onload=alert(1)></svg>")},
            {"name": "a.png", "data": b64(b"not an image at all")},
            {"name": "a.png", "data": "%%%not base64%%%"},
            {"name": "big.png", "data": b64(PNG + b"\x00" * (5 * 1024 * 1024))},
        ]:
            res = self.call("post", "/api/feedback/", RAVI, {"kind": "bug", "title": "t", "body": "b", "images": [image]})
            self.assertEqual(res.status_code, 400, image["name"])
        six = [{"name": "a.png", "data": b64(PNG)}] * 6
        self.assertEqual(self.call("post", "/api/feedback/", RAVI, {"kind": "bug", "title": "t", "body": "b", "images": six}).status_code, 400)
        self.assertEqual(Feedback.objects.count(), 0)
        self.assertEqual(FeedbackImage.objects.count(), 0)

    def test_jpeg_gif_webp_accepted_and_name_is_cleaned(self):
        samples = {
            "image/jpeg": b"\xff\xd8\xff\xe0" + b"\x00" * 16,
            "image/gif": b"GIF89a" + b"\x00" * 16,
            "image/webp": b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x00" * 16,
        }
        for content_type, raw in samples.items():
            ticket = self.create(RAVI, images=[{"name": "..\\<b>x.bin", "data": b64(raw)}])
            image = ticket["messages"][0]["images"][0]
            self.assertEqual(image["content_type"], content_type)
            self.assertEqual(image["name"], "..bx.bin")

    def test_needs_sign_in(self):
        self.assertIn(self.client.get("/api/feedback/").status_code, (401, 403))
