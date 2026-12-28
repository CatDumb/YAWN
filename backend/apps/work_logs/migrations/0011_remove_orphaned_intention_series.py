from django.db import migrations


def remove_orphaned_intention_series(apps, schema_editor):
    """Deleted or replaced intentions used to leave their private note in an empty series."""
    WorkIntentionSeries = apps.get_model("work_logs", "WorkIntentionSeries")
    WorkIntentionSeries.objects.filter(occurrences__isnull=True).delete()


class Migration(migrations.Migration):
    dependencies = [
        ("work_logs", "0010_repair_company_local_cutoffs"),
    ]

    operations = [
        migrations.RunPython(remove_orphaned_intention_series, migrations.RunPython.noop),
    ]
