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
import select
import signal
import sys
import time

if len(sys.argv) < 4 or sys.argv[2] != '--':
    sys.exit('usage: sign-in-terminal.py <8 hex chars> -- <command> [args...]')
typed, cmd = sys.argv[1], sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
buf = b''
sent = False
deadline = time.monotonic() + 60
timed_out = False
while True:
    left = deadline - time.monotonic()
    if left <= 0:
        timed_out = True
        break
    ready, _, _ = select.select([fd], [], [], min(left, 1.0))
    if not ready:
        continue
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
if timed_out:
    os.kill(pid, signal.SIGKILL)
_, status = os.waitpid(pid, 0)
sys.stdout.write(buf.decode('utf-8', 'replace').replace('\r\n', '\n'))
if timed_out:
    sys.stderr.write('sign-in-terminal: timed out after 60 s\n')
    sys.exit(124)
sys.exit(os.waitstatus_to_exitcode(status))
