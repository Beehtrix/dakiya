from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("accounts", "0003_must_change_password")]

    operations = [
        migrations.AddField(
            model_name="user",
            name="is_beta",
            field=models.BooleanField(default=False),
        ),
    ]
