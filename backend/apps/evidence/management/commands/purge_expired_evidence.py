from django.core.management.base import BaseCommand, CommandError

from apps.evidence.services import purge_expired


class Command(BaseCommand):
    help = "Delete evidence images past their retention deadline. Safe to repeat or interrupt."

    def handle(self, *args, **options):
        deleted, failed = purge_expired()
        self.stdout.write(f"Deleted {deleted} evidence image(s).")
        if failed:
            raise CommandError(f"{failed} evidence image(s) not deleted; the next run retries.")
