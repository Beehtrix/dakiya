import json
from pathlib import Path

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError

from workspaces.postman_import import import_directory


class Command(BaseCommand):
    help = (
        "Import Postman workspaces from a folder written by tools/postman_pull.py. "
        "The named user becomes admin of every workspace created. Dry run by default."
    )

    def add_arguments(self, parser):
        parser.add_argument("directory", help="Folder holding one sub-folder per workspace.")
        parser.add_argument("--user", required=True, help="Fiberline username that will own the import.")
        parser.add_argument("--apply", action="store_true", help="Write to the database. Without it, nothing is saved.")

    def handle(self, *args, directory, user, apply, **options):
        root = Path(directory)
        if not root.is_dir():
            raise CommandError(f"{root} is not a folder.")
        try:
            owner = get_user_model().objects.get(username=user)
        except get_user_model().DoesNotExist:
            raise CommandError(f"No Fiberline user '{user}'. Sign in once as that user first.")

        report = import_directory(root, owner, dry_run=not apply)
        self.stdout.write(self.style.WARNING("DRY RUN: nothing was saved. Add --apply to import.") if not apply else "Imported.")
        self.stdout.write(json.dumps(dict(sorted(report.counts.items())), indent=2))
        for line in report.warnings:
            self.stdout.write(f"  - {line}")
        if report.counts["warnings"] > len(report.warnings):
            self.stdout.write(f"  ... and {report.counts['warnings'] - len(report.warnings)} more warnings")
