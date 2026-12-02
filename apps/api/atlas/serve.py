"""Migrate, seed and start the Atlas API."""
import os
import socket
import subprocess
import sys

import uvicorn

from .db import seed
from .private_access import enabled
from .workspaces import upgrade_workspaces


def main():
    subprocess.run([sys.executable, '-m', 'alembic', 'upgrade', 'head'], check=True)
    seed()
    if enabled():
        upgrade_workspaces()
    loopback = os.getenv('ATLAS_API_LOOPBACK') == '1'
    with socket.socket(socket.AF_INET if loopback else socket.AF_INET6, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if not loopback:
            listener.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        listener.bind(('127.0.0.1' if loopback else '::', int(os.getenv('PORT', '8000'))))
        listener.listen(1024)
        uvicorn.Server(uvicorn.Config('atlas.main:app', log_level='info', access_log=False)).run(sockets=[listener])


if __name__ == '__main__':
    main()
