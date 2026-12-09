"""Re-encrypts every stored secret with the current FIBERLINE_ENCRYPTION_KEY.

    python manage.py rotate_encryption_key          re-encrypt everything
    python manage.py rotate_encryption_key --check  only verify every value can be decrypted

See config/encryption.py for the rotation steps.
"""

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from config.encryption import DecryptionError
from workspaces.models import ApiRequest, Variable

TARGETS = [(Variable, "value"), (ApiRequest, "auth_config")]
BATCH = 500


class Command(BaseCommand):
    help = "Re-encrypt stored secrets with the current key, or check that all of them decrypt."

    def add_arguments(self, parser):
        parser.add_argument("--check", action="store_true", help="Only check; change nothing.")

    def handle(self, *args, check=False, **options):
        for model, field in TARGETS:
            ids = list(model.objects.order_by("id").values_list("id", flat=True))
            done = 0
            for start in range(0, len(ids), BATCH):
                chunk = ids[start:start + BATCH]
                try:
                    with transaction.atomic():
                        rows = list(model.objects.filter(id__in=chunk).only("id", field))
                        if not check:
                            # Reading decrypted with any listed key; saving encrypts with the current one.
                            model.objects.bulk_update(rows, [field])
                except DecryptionError as exc:
                    raise CommandError(f"{model.__name__}.{field}: {exc}") from exc
                done += len(rows)
            verb = "checked" if check else "re-encrypted"
            self.stdout.write(f"{model.__name__}.{field}: {done} {verb}")
        self.stdout.write(self.style.SUCCESS("All secrets decrypt with the configured keys." if check else "Done."))
