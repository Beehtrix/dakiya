# Use PyMySQL as the MySQL/MariaDB driver. It is pure Python, so no C build tools are needed.
import pymysql

pymysql.install_as_MySQLdb()
