from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0006_import_source_id")]

    operations = [
        migrations.AddField(
            model_name="workspace",
            name="visibility",
            field=models.CharField(
                choices=[("private", "Private"), ("public", "Public")], default="private", max_length=10
            ),
        ),
    ]
