from datetime import timedelta

from django.core.files.storage import storages
from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.seating.models import Floor
from apps.seating.services import PLAN_DIRECTORY


class Command(BaseCommand):
    help = "Delete floor plan files that no floor uses, for example after a storage failure."

    def handle(self, *args, **options):
        storage = storages["private"]
        try:
            names = storage.listdir(PLAN_DIRECTORY)[1]
        except FileNotFoundError:
            names = []
        # The age limit protects an upload whose database write has not committed yet.
        cutoff = timezone.now() - timedelta(hours=1)
        deleted = 0
        for name in names:
            key = f"{PLAN_DIRECTORY}/{name}"
            if storage.get_modified_time(key) > cutoff:
                continue
            if Floor.objects.filter(plan_key=key).exists():
                continue
            storage.delete(key)
            deleted += 1
        self.stdout.write(f"Deleted {deleted} orphan floor plan file(s).")
