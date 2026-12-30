"""The user directory (OpenLDAP), as Dakiya manages it.

Users are inetOrgPerson entries in ou=users. A user's role is kept in two places on purpose:

- ``employeeType`` holds the role (admin, editor, viewer or beta), also while the user is disabled;
- membership of the matching ``dakiya-<role>s`` group is what lets the user in, because
  Authelia's access rules require one of these groups. A disabled user is in no role group.

The backend binds as cn=dakiya-backend, which may write only ou=users and ou=groups
(see dakiya-infra/scripts/ldap-admin.sh). Passwords are stored as salted SHA hashes, the
same scheme slappasswd uses, and are never logged or returned except a new temporary one.
"""

from __future__ import annotations

import secrets
import string
from dataclasses import dataclass

from django.conf import settings
from django.utils.module_loading import import_string
from ldap3 import BASE, HASHED_SALTED_SHA, MODIFY_ADD, MODIFY_DELETE, MODIFY_REPLACE, SUBTREE, Connection, Server
from ldap3.core.exceptions import LDAPEntryAlreadyExistsResult, LDAPException
from ldap3.utils.conv import escape_filter_chars
from ldap3.utils.dn import escape_rdn
from ldap3.utils.hashed import hashed

ROLES = ("admin", "editor", "viewer", "beta")
ROLE_GROUPS = {
    "admin": "dakiya-admins",
    "editor": "dakiya-editors",
    "viewer": "dakiya-viewers",
    "beta": "dakiya-beta-testers",
}
TIMEOUT_SECONDS = 10


class DirectoryError(Exception):
    """A problem the admin can act on. The message is safe to show."""


class DirectoryUnavailable(DirectoryError):
    pass


class UserNotFound(DirectoryError):
    pass


class UserExists(DirectoryError):
    pass


@dataclass
class DirectoryUser:
    username: str
    display_name: str
    email: str
    role: str
    active: bool


def generate_password(length: int = 16) -> str:
    """A temporary password: letters and digits, without look-alike characters."""
    alphabet = "".join(c for c in string.ascii_letters + string.digits if c not in "Il1O0o")
    return "".join(secrets.choice(alphabet) for _ in range(length))


def get_directory():
    """The configured directory. Tests swap in an in-memory one through settings."""
    return import_string(settings.DAKIYA_DIRECTORY_CLASS)()


class LdapDirectory:
    def __init__(self):
        self.url = settings.LDAP_URL
        self.base_dn = settings.LDAP_BASE_DN
        self.bind_dn = settings.LDAP_BIND_DN
        self.bind_password = settings.LDAP_BIND_PASSWORD
        self.users_dn = f"ou=users,{self.base_dn}"
        self.groups_dn = f"ou=groups,{self.base_dn}"
        if not (self.url and self.bind_dn and self.bind_password):
            raise DirectoryUnavailable("User management is not configured on the server (LDAP settings).")

    # ---------- connection ----------

    def _server(self):
        return Server(self.url, connect_timeout=TIMEOUT_SECONDS)

    def _connect(self) -> Connection:
        try:
            return Connection(
                self._server(),
                user=self.bind_dn,
                password=self.bind_password,
                auto_bind=True,
                receive_timeout=TIMEOUT_SECONDS,
                raise_exceptions=True,
            )
        except LDAPException as exc:
            raise DirectoryUnavailable("The user directory is not reachable. Try again shortly.") from exc

    def _user_dn(self, username: str) -> str:
        return f"uid={escape_rdn(username)},{self.users_dn}"

    def _group_dn(self, role: str) -> str:
        return f"cn={ROLE_GROUPS[role]},{self.groups_dn}"

    @staticmethod
    def _norm(dn: str) -> str:
        return dn.replace(" ", "").lower()

    def _role_members(self, conn) -> dict[str, set[str]]:
        """Normalised member DNs of each role group."""
        members = {}
        for role in ROLES:
            conn.search(self._group_dn(role), "(objectClass=groupOfNames)", BASE, attributes=["member"])
            values = conn.entries[0].member.values if conn.entries else []
            members[role] = {self._norm(v) for v in values}
        return members

    def _remove_member(self, conn, role, dn, members) -> None:
        """Takes a user out of a role group. groupOfNames must keep at least one member, so the
        last user is swapped for the backend's own (non-user) account in the same change."""
        group_members = members[role] - {self._norm(dn)}
        change = [(MODIFY_DELETE, [dn])]
        if not group_members:
            change.insert(0, (MODIFY_ADD, [self.bind_dn]))
        conn.modify(self._group_dn(role), {"member": change})

    def _to_user(self, entry, members) -> DirectoryUser:
        dn = self._norm(entry.entry_dn)
        in_groups = [role for role in ROLES if dn in members[role]]
        stored = str(entry.employeeType.value or "") if "employeeType" in entry else ""
        # Users made with ldap-admin.sh have no employeeType: their group is their role.
        role = stored if stored in ROLES else (in_groups[0] if in_groups else "viewer")
        return DirectoryUser(
            username=str(entry.uid.value),
            display_name=str(entry.displayName.value or entry.cn.value or entry.uid.value),
            email=str(entry.mail.value or ""),
            role=role,
            active=bool(in_groups),
        )

    _ATTRS = ["uid", "cn", "displayName", "mail", "employeeType"]

    # ---------- reads ----------

    def list_users(self) -> list[DirectoryUser]:
        with self._connect() as conn:
            members = self._role_members(conn)
            conn.search(self.users_dn, "(objectClass=inetOrgPerson)", SUBTREE, attributes=self._ATTRS)
            users = [self._to_user(e, members) for e in conn.entries]
        return sorted(users, key=lambda u: u.username)

    def get_user(self, username: str) -> DirectoryUser:
        with self._connect() as conn:
            return self._get(conn, username)

    def _get(self, conn, username) -> DirectoryUser:
        members = self._role_members(conn)
        conn.search(
            self.users_dn,
            f"(&(objectClass=inetOrgPerson)(uid={escape_filter_chars(username)}))",
            SUBTREE,
            attributes=self._ATTRS,
        )
        if not conn.entries:
            raise UserNotFound(f'No user "{username}".')
        return self._to_user(conn.entries[0], members)

    def check_password(self, username: str, password: str) -> bool:
        """True when the password is the user's current one (a bind as that user succeeds)."""
        if not password:
            return False
        conn = None
        try:
            conn = Connection(
                self._server(), user=self._user_dn(username), password=password, receive_timeout=TIMEOUT_SECONDS
            )
            return bool(conn.bind())
        except LDAPException as exc:
            raise DirectoryUnavailable("The user directory is not reachable. Try again shortly.") from exc
        finally:
            if conn is not None:
                try:
                    conn.unbind()
                except LDAPException:
                    pass

    # ---------- writes ----------

    def create_user(self, username, display_name, email, role, password) -> DirectoryUser:
        dn = self._user_dn(username)
        attributes = {
            "uid": username,
            "cn": display_name,
            "sn": display_name.split()[-1] if display_name.split() else username,
            "displayName": display_name,
            "mail": email,
            "employeeType": role,
            "userPassword": hashed(HASHED_SALTED_SHA, password),
        }
        with self._connect() as conn:
            try:
                conn.add(dn, ["inetOrgPerson"], attributes)
            except LDAPEntryAlreadyExistsResult as exc:
                raise UserExists(f'A user "{username}" already exists.') from exc
            try:
                conn.modify(self._group_dn(role), {"member": [(MODIFY_ADD, [dn])]})
            except LDAPException:
                conn.delete(dn)  # Do not leave a user who can never sign in.
                raise
            return self._get(conn, username)

    def update_user(self, username, *, display_name=None, email=None, role=None, active=None) -> DirectoryUser:
        with self._connect() as conn:
            current = self._get(conn, username)
            dn = self._user_dn(username)
            changes = {}
            if display_name is not None:
                changes["displayName"] = [(MODIFY_REPLACE, [display_name])]
                changes["cn"] = [(MODIFY_REPLACE, [display_name])]
            if email is not None:
                changes["mail"] = [(MODIFY_REPLACE, [email])]
            new_role = role or current.role
            if role is not None:
                changes["employeeType"] = [(MODIFY_REPLACE, [role])]
            if changes:
                conn.modify(dn, changes)

            want_active = current.active if active is None else active
            members = self._role_members(conn)
            ndn = self._norm(dn)
            for r in ROLES:
                inside = ndn in members[r]
                should = want_active and r == new_role
                if inside and not should:
                    self._remove_member(conn, r, dn, members)
                elif should and not inside:
                    conn.modify(self._group_dn(r), {"member": [(MODIFY_ADD, [dn])]})
            return self._get(conn, username)

    def set_password(self, username: str, password: str) -> None:
        with self._connect() as conn:
            self._get(conn, username)
            conn.modify(self._user_dn(username), {"userPassword": [(MODIFY_REPLACE, [hashed(HASHED_SALTED_SHA, password)])]})

    def delete_user(self, username: str) -> None:
        with self._connect() as conn:
            self._get(conn, username)
            dn = self._user_dn(username)
            members = self._role_members(conn)
            for r in ROLES:
                if self._norm(dn) in members[r]:
                    self._remove_member(conn, r, dn, members)
            conn.delete(dn)
