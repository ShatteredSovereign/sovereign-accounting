#!/usr/bin/env python3
"""Stands in for a person typing at a terminal, for the demo only.

sa sign refuses to run unless stdin and stdout are a real terminal, so a script cannot sign. This
helper runs a command inside a pseudo-terminal and types the first 8 characters of the content hash
(the confirmation sa sign asks for) when the prompt appears. The runner passes it the hash it read
from 'sa show', which is what a reviewer would have looked at.

  sign-in-terminal.py <8 hex chars> -- <command> [args...]

Unix only (Python standard library, no packages). On Windows, type the confirmation yourself.
"""
import os
import pty
import sys

if len(sys.argv) < 4 or sys.argv[2] != '--':
    sys.exit('usage: sign-in-terminal.py <8 hex chars> -- <command> [args...]')
typed, cmd = sys.argv[1], sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
buf = b''
sent = False
while True:
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    buf += data
    if not sent and b'press Enter to cancel:' in buf:
        os.write(fd, (typed + '\n').encode())
        sent = True
_, status = os.waitpid(pid, 0)
sys.stdout.write(buf.decode('utf-8', 'replace').replace('\r\n', '\n'))
sys.exit(os.waitstatus_to_exitcode(status))
