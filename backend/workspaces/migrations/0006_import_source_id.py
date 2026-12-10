from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0005_workspace_presence")]

    operations = [
        migrations.AddField(
            model_name=model,
            name="import_source_id",
            field=models.CharField(blank=True, db_index=True, max_length=100),
        )
        for model in ("workspace", "collection", "environment")
    ]
