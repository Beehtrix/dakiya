from django.contrib.auth.models import AbstractUser


class User(AbstractUser):
    """Fiberline user.

    A custom user model from the start, so fields can be added later without a painful
    migration. Sign-in is handled by Authelia (LDAP). Global roles come from LDAP groups.
    """
