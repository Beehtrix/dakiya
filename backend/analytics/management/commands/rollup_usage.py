from django.core.management.base import BaseCommand

from analytics import rollup


class Command(BaseCommand):
    help = "Summarise usage events into the hourly tables the analytics dashboard reads. Run hourly."

    def handle(self, *args, **options):
        result = rollup.run()
        self.stdout.write(f"rollup_usage: {result['hours']} hour(s), {result['rows']} row(s), {result['pruned']} old event(s) removed")
